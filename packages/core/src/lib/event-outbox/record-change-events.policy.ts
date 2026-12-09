import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { IOutboxWriteInput } from '@gauzy/contracts';
import { endsTransaction } from './ends-transaction';
import { EventConsumerRegistry } from './event-consumer.registry';
import { describeFailure } from './event-outbox.service';
import {
	IRecordChange,
	IRecordChangeScope,
	IRecordChangeType,
	RecordChangeAction,
	recordChangeEventName,
	recordChangeOutboxInput,
	recordChangeScopeOf,
	recordChangeTypeOf
} from './record-change-types';

/**
 * Decides, per tenant, whether record changes are appended whoever consumes them: a tenant that publishes them to
 * its webhooks and automations.
 */
export interface IRecordChangeEventsPolicy {
	/**
	 * Asked inside the writing transaction, once for each changed record of a type no consumer is registered for, so
	 * it answers from what it already holds rather than with a read of its own.
	 *
	 * @param scope The tenant, organization and record type of the change.
	 * @returns True when the change is appended.
	 */
	appendsRecordChanges(scope: IRecordChangeScope): boolean | Promise<boolean>;
}

/**
 * The policy is optional. Unbound, a record change is appended only when an outbox consumer is registered for its
 * event name, and with none registered a write does no more than that check.
 */
export const RECORD_CHANGE_EVENTS_POLICY = Symbol('RECORD_CHANGE_EVENTS_POLICY');

/**
 * Turns a record change into the outbox row that tells of it, when something wants it.
 */
@Injectable()
export class RecordChangeEventsGate {
	private readonly logger = new Logger(RecordChangeEventsGate.name);

	constructor(
		private readonly registry: EventConsumerRegistry,
		@Optional()
		@Inject(RECORD_CHANGE_EVENTS_POLICY)
		private readonly policy?: IRecordChangeEventsPolicy
	) {}

	/**
	 * The record type a table holds, when something could want its events: a consumer registered for one of its event
	 * names, or a bound policy. It reads no record, so a subscriber asks it before it reads the write.
	 *
	 * @param tableName The table an ORM wrote to.
	 * @returns The record type, or undefined.
	 */
	watchedTypeOf(tableName: string | undefined): IRecordChangeType | undefined {
		const type = recordChangeTypeOf(tableName);
		if (!type) {
			return undefined;
		}
		if (this.policy) {
			return type;
		}
		const consumed = Object.values(RecordChangeAction).some((action) => this.isConsumed(type.recordType, action));
		if (!consumed) {
			return undefined;
		}
		return type;
	}

	/**
	 * The outbox row of a change: when an outbox consumer is registered for its event name, or the policy appends the
	 * changes of its tenant. A policy that fails appends nothing, and never fails the write.
	 *
	 * @param change The change.
	 * @returns The row to append, or undefined.
	 */
	async outboxInputFor(change: IRecordChange): Promise<IOutboxWriteInput | undefined> {
		const scope = recordChangeScopeOf(change);
		if (!scope) {
			return undefined;
		}
		const wanted = await this.isWanted(change, scope);
		if (!wanted) {
			return undefined;
		}
		return recordChangeOutboxInput(change, scope);
	}

	/**
	 * Handles an append that failed: the event is lost and logged, and the write goes on, unless the failure ended the
	 * write's whole transaction (see {@link endsTransaction}), in which case the write must fail too.
	 *
	 * @param input The row that could not be appended.
	 * @param error The failure.
	 * @throws The failure, when it ended the transaction.
	 */
	appendFailed(input: IOutboxWriteInput, error: unknown): void {
		if (endsTransaction(error)) {
			throw error;
		}
		this.logger.warn(
			`The ${input.name} event of ${input.aggregateType} ${input.aggregateId} was not written: ${describeFailure(error)}`
		);
	}

	private isConsumed(recordType: string, action: RecordChangeAction): boolean {
		const eventName = recordChangeEventName(recordType, action);
		return this.registry.consumersFor(eventName).length > 0;
	}

	private async isWanted(change: IRecordChange, scope: IRecordChangeScope): Promise<boolean> {
		if (this.isConsumed(change.type.recordType, change.action)) {
			return true;
		}
		const eventName = recordChangeEventName(change.type.recordType, change.action);
		if (!this.policy) {
			return false;
		}
		try {
			return (await this.policy.appendsRecordChanges(scope)) === true;
		} catch (error) {
			this.logger.warn(`The record change policy failed for ${eventName}: ${describeFailure(error)}`);
			return false;
		}
	}
}
