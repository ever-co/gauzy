import { DataSource } from 'typeorm';
import { IOutboxWriteInput, ITimesheet, TimesheetStatus } from '@gauzy/contracts';
import { MultiORMEnum, getORMType } from '../core/utils';
import { EventOutboxService } from '../event-outbox/event-outbox.service';
import { locksRowsForChange } from './time-log/time-log-history.writer';

/**
 * A timesheet submitted, withdrawn, or given another status. Time entries keep their own `time_log.*` facts
 * (`time-log-facts.service.ts`), and no second event tells of them.
 */
export const TIMESHEET_STATUS_CHANGED = 'time_tracking.timesheet.status_changed';

/** The aggregate every `time_tracking.timesheet.*` outbox row is written under. */
export const TIMESHEET_AGGREGATE_TYPE = 'TIMESHEET';

/** How a timesheet changed. */
export enum TimesheetStatusTransition {
	/** Submitted for approval. */
	SUBMITTED = 'SUBMITTED',
	/** Withdrawn after it was submitted (`unsubmit`). */
	WITHDRAWN = 'WITHDRAWN',
	/** Given another status: approved, denied, or sent back. */
	STATUS_CHANGED = 'STATUS_CHANGED'
}

/** The fields of a timesheet a `time_tracking.timesheet.status_changed` event is built from. */
export type TimesheetStatusFields = Pick<
	ITimesheet,
	'id' | 'tenantId' | 'organizationId' | 'employeeId' | 'status' | 'submittedAt' | 'approvedAt' | 'approvedById'
>;

/** One change of one timesheet, with the timesheet as the write left it. */
export interface ITimesheetStatusChange {
	readonly timesheet: Readonly<TimesheetStatusFields>;
	readonly transition: TimesheetStatusTransition;
	/** The status before the change: the same as the timesheet's for a submit or a withdrawal. */
	readonly previousStatus: TimesheetStatus | null;
}

/**
 * What a `time_tracking.timesheet.status_changed` event carries: the timesheet's ids, statuses and dates, never the
 * reason given for a denial.
 *
 * @param change The change.
 */
export function timesheetStatusChangedData(change: ITimesheetStatusChange): Record<string, unknown> {
	const { timesheet } = change;
	return {
		timesheetId: timesheet.id,
		employeeId: timesheet.employeeId ?? null,
		transition: change.transition,
		status: timesheet.status ?? null,
		previousStatus: change.previousStatus ?? null,
		submittedAt: timesheet.submittedAt ?? null,
		approvedAt: timesheet.approvedAt ?? null,
		approvedById: timesheet.approvedById ?? null
	};
}

/**
 * The outbox row of one change of one timesheet, in the timesheet's own tenant and organization.
 *
 * @param change The change.
 */
export function timesheetStatusChangedInput(change: ITimesheetStatusChange): IOutboxWriteInput {
	const { timesheet } = change;
	return {
		name: TIMESHEET_STATUS_CHANGED,
		aggregateType: TIMESHEET_AGGREGATE_TYPE,
		aggregateId: timesheet.id,
		data: timesheetStatusChangedData(change),
		tenantId: timesheet.tenantId,
		organizationId: timesheet.organizationId
	};
}

/** The manager an outbox row is appended through: a TypeORM or a MikroORM one (see `EventOutboxService.append`). */
export type OutboxAppendManager = Parameters<EventOutboxService['append']>[0];

/**
 * Whether a time-tracking event is appended in the transaction of its write: the write and the outbox go through
 * TypeORM, on a database that locks rows. Otherwise it is appended right after the write, in a transaction of its own
 * ({@link appendInTransactionOfItsOwn}).
 */
export function appendsEventsWithinWrites(): boolean {
	return getORMType() === MultiORMEnum.TypeORM && locksRowsForChange();
}

/**
 * Appends outbox rows one after the other, through the manager they are handed.
 *
 * @param outbox The outbox.
 * @param manager The manager of the transaction (or savepoint) the rows are written in.
 * @param inputs The rows.
 */
export async function appendEach(
	outbox: EventOutboxService,
	manager: OutboxAppendManager,
	inputs: readonly IOutboxWriteInput[]
): Promise<void> {
	for (const input of inputs) {
		await outbox.append(manager, input);
	}
}

/**
 * Appends through the ORM `DB_ORM` configures (under MikroORM the outbox's TypeORM entity maps its base columns
 * only, so the row is written through MikroORM), in a transaction of its own.
 *
 * @param outbox The outbox.
 * @param dataSource The TypeORM data source, if there is one: without it, and outside MikroORM, nothing is written.
 * @param inputs The rows, written in one transaction.
 */
export async function appendInTransactionOfItsOwn(
	outbox: EventOutboxService,
	dataSource: DataSource | undefined,
	inputs: readonly IOutboxWriteInput[]
): Promise<void> {
	if (getORMType() === MultiORMEnum.MikroORM) {
		const em = outbox.mikroOrmEventOutboxRepository?.getEntityManager?.();
		if (em) {
			await em.fork().transactional((transaction) => appendEach(outbox, transaction as never, inputs));
			return;
		}
	}
	if (!dataSource) {
		return;
	}
	await dataSource.manager.transaction((manager) => appendEach(outbox, manager, inputs));
}
