import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { ID, IOutboxWriteInput } from '@gauzy/contracts';
import { EventConsumerRegistry } from '../../event-outbox/event-consumer.registry';
import { EventOutboxService } from '../../event-outbox/event-outbox.service';
import { endsTransaction } from '../time-log/time-log-facts.service';
import {
	appendEach,
	appendInTransactionOfItsOwn,
	appendsEventsWithinWrites,
	ITimesheetStatusChange,
	TIMESHEET_STATUS_CHANGED,
	TimesheetStatusFields,
	timesheetStatusChangedInput
} from '../time-tracking-events';
import { Timesheet } from './timesheet.entity';

/** Reads the changes a write made, through the manager it is handed (see `TimesheetStatusEventsService.readChanges`). */
export type TimesheetStatusChangeReader = (manager: EntityManager) => Promise<ITimesheetStatusChange[]>;

/**
 * The timesheets as a write left them, with the fields their `time_tracking.timesheet.status_changed` event carries.
 *
 * @param manager The manager to read through.
 * @param ids The timesheets.
 */
export async function readTimesheetsAsChanged(
	manager: EntityManager,
	ids: readonly ID[]
): Promise<TimesheetStatusFields[]> {
	if (ids.length === 0) {
		return [];
	}
	return await manager.find(Timesheet, {
		where: { id: In([...ids]) },
		select: {
			id: true,
			tenantId: true,
			organizationId: true,
			employeeId: true,
			status: true,
			submittedAt: true,
			approvedAt: true,
			approvedById: true
		}
	});
}

/**
 * Writes `time_tracking.timesheet.status_changed` to the event outbox: one event per timesheet a submit, a withdrawal
 * or a status change changed.
 *
 * The event is appended only while an outbox consumer is registered for it ({@link isConsumed}): with none, a
 * timesheet write writes exactly what it wrote before the event existed. It is appended the way the time entry facts
 * are (`TimeLogFactsService`): in the transaction of its write, through a savepoint, where the outbox can share that
 * transaction, and right after the write, in a transaction of its own, under MikroORM and on SQLite. An event that
 * cannot be written is logged and never fails the change of a timesheet.
 */
@Injectable()
export class TimesheetStatusEventsService {
	private readonly logger = new Logger(TimesheetStatusEventsService.name);

	constructor(
		private readonly outbox: EventOutboxService,
		private readonly registry: EventConsumerRegistry,
		@Optional() private readonly dataSource?: DataSource
	) {}

	/**
	 * Whether an outbox consumer of this process is registered for the event: only then is it appended.
	 */
	isConsumed(): boolean {
		const consumers = this.registry.consumersFor(TIMESHEET_STATUS_CHANGED);
		return consumers.length > 0;
	}

	/**
	 * Whether the events are appended in the transaction of their write ({@link recordWithin}); otherwise
	 * {@link record} appends them right after it.
	 */
	appendsWithinWrites(): boolean {
		return appendsEventsWithinWrites();
	}

	/**
	 * Reads the changes a write made through a savepoint of the manager it is handed (the write's transaction, or a
	 * transaction of its own when there is none to share): a read that fails is undone alone and logged, and tells of
	 * nothing, but never fails the write. Throws only an error that ended the write's whole transaction (see
	 * `endsTransaction`).
	 *
	 * @param manager The manager of the write's transaction, or a manager in no transaction.
	 * @param read How to read the changes.
	 */
	async readChanges(manager: EntityManager, read: TimesheetStatusChangeReader): Promise<ITimesheetStatusChange[]> {
		try {
			return await manager.transaction((savepoint) => read(savepoint));
		} catch (error) {
			if (endsTransaction(error)) {
				throw error;
			}
			this.logger.warn(
				`The ${TIMESHEET_STATUS_CHANGED} events were not written: the timesheets could not be read back: ${
					(error as Error)?.message
				}`
			);
			return [];
		}
	}

	/**
	 * Appends one event per change in the transaction of the write, through a savepoint: they commit with the write,
	 * and events that cannot be written are undone alone and logged. Throws only an error that ended the write's whole
	 * transaction (see `endsTransaction`): that write is gone, and must fail.
	 *
	 * @param manager The manager of the write's open TypeORM transaction.
	 * @param changes The changes the write made.
	 */
	async recordWithin(manager: EntityManager, changes: readonly ITimesheetStatusChange[]): Promise<void> {
		const inputs = this.inputsOf(changes);
		if (inputs.length === 0) {
			return;
		}
		try {
			await manager.transaction((savepoint) => appendEach(this.outbox, savepoint, inputs));
		} catch (error) {
			if (endsTransaction(error)) {
				throw error;
			}
			this.warnNotWritten(inputs, error);
		}
	}

	/**
	 * Appends one event per change right after the write, in a transaction of its own: for a write that runs in no
	 * transaction the outbox can share (see {@link appendsWithinWrites}). Never throws.
	 *
	 * @param changes The changes the write made.
	 */
	async record(changes: readonly ITimesheetStatusChange[]): Promise<void> {
		const inputs = this.inputsOf(changes);
		if (inputs.length === 0) {
			return;
		}
		try {
			await appendInTransactionOfItsOwn(this.outbox, this.dataSource, inputs);
		} catch (error) {
			this.warnNotWritten(inputs, error);
		}
	}

	/** The outbox rows of the changes that state their timesheet, its tenant and its organization. */
	private inputsOf(changes: readonly ITimesheetStatusChange[]): IOutboxWriteInput[] {
		const scoped = changes.filter((change) => this.isScoped(change));
		return scoped.map(timesheetStatusChangedInput);
	}

	/**
	 * Whether an event can be written for the change: its timesheet has an id, and states its own tenant and
	 * organization. Without them the outbox takes the request's, and an event stored with no organization would reach
	 * the consumers of every organization of the tenant: such an event is logged, not written.
	 */
	private isScoped(change: ITimesheetStatusChange): boolean {
		const { timesheet } = change;
		if (!timesheet?.id) {
			return false;
		}
		const statesScope = Boolean(timesheet.tenantId) && Boolean(timesheet.organizationId);
		if (!statesScope) {
			this.logger.warn(
				`The ${TIMESHEET_STATUS_CHANGED} event of timesheet ${timesheet.id} was not written: it states no tenant or organization`
			);
		}
		return statesScope;
	}

	private warnNotWritten(inputs: readonly IOutboxWriteInput[], error: unknown): void {
		const timesheetIds = inputs.map((input) => input.aggregateId).join(', ');
		this.logger.warn(
			`The ${TIMESHEET_STATUS_CHANGED} events of timesheets ${timesheetIds} were not written: ${(error as Error)?.message}`
		);
	}
}
