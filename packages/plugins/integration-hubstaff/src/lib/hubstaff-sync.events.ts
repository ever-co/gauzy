import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
	BaseEntityEnum,
	EmployeeNotificationTypeEnum,
	HubstaffErrorCode,
	HubstaffRunOutcome,
	ID,
	IOutboxWriteInput,
	PermissionsEnum
} from '@gauzy/contracts';
import {
	Employee,
	EventOutbox,
	EventOutboxService,
	IOperationStepContext,
	MultiORMEnum,
	NotificationDispatcher,
	registerNotificationCategories
} from '@gauzy/core';
import { IHubstaffSyncRunInput, IHubstaffSyncRunVariables } from './hubstaff-sync-run.definition';

/** The aggregate of a run's facts: the run, by its id. */
export const HUBSTAFF_SYNC_RUN_AGGREGATE_TYPE = 'hubstaff_sync_run';
/** The aggregate of a connection's facts: the connection, by its id. */
export const HUBSTAFF_CONNECTION_AGGREGATE_TYPE = 'hubstaff_connection';

/** The facts a Hubstaff sync run appends to the event outbox, for automation rules and webhooks. */
export enum HubstaffSyncEvent {
	/** A run imported everything it was asked. */
	RUN_SUCCEEDED = 'hubstaff_sync_run.succeeded',
	/** A run ended on an error, or on an authorization Hubstaff refused. */
	RUN_FAILED = 'hubstaff_sync_run.failed',
	/** A run ended once Hubstaff's limits had used its wait budget: what it imported stays. */
	RUN_RATE_LIMITED = 'hubstaff_sync_run.rate_limited',
	/** Hubstaff refused a connection's authorization that was accepted until then. */
	AUTHORIZATION_EXPIRED = 'hubstaff_connection.authorization_expired'
}

/** The category of the notice a connection's administrators receive when its runs fail. */
export const HUBSTAFF_SYNC_FAILED_CATEGORY = 'hubstaff.sync_failed';

/** Who is told: the people who may change the organization's integrations. */
export const HUBSTAFF_SYNC_NOTICE_PERMISSION = PermissionsEnum.INTEGRATION_EDIT;

registerNotificationCategories([
	{
		key: HUBSTAFF_SYNC_FAILED_CATEGORY,
		owner: '@gauzy/plugin-integration-hubstaff',
		type: EmployeeNotificationTypeEnum.BROADCAST,
		label: 'Hubstaff sync failed',
		description: "A Hubstaff connection's sync run failed, or Hubstaff refused its authorization."
	}
]);

/** How a run ended, as its facts and its notice tell it. */
export interface IHubstaffRunEnding {
	outcome: HubstaffRunOutcome;
	/** The code of the error a failed run ended on. */
	errorCode?: string;
	/** Hubstaff refused an authorization it accepted until this run. */
	authorizationExpired?: boolean;
}

/** The fact a run's outcome appends, if any: a cancelled run appends none. */
export function runEventOf(outcome: HubstaffRunOutcome): HubstaffSyncEvent | undefined {
	switch (outcome) {
		case HubstaffRunOutcome.SUCCEEDED:
			return HubstaffSyncEvent.RUN_SUCCEEDED;
		case HubstaffRunOutcome.RATE_LIMITED:
			return HubstaffSyncEvent.RUN_RATE_LIMITED;
		case HubstaffRunOutcome.FAILED:
		case HubstaffRunOutcome.AUTHORIZATION_EXPIRED:
			return HubstaffSyncEvent.RUN_FAILED;
		default:
			return undefined;
	}
}

/**
 * The outbox rows of a run's end: the run's own fact, and the connection's when its authorization expired. They carry
 * ids, days and counts only: no credential and no record a run imported.
 */
export function runEndFacts(
	input: IHubstaffSyncRunInput,
	runId: ID,
	variables: IHubstaffSyncRunVariables,
	ending: IHubstaffRunEnding
): IOutboxWriteInput[] {
	const scope = { tenantId: input.tenantId, organizationId: input.organizationId };
	const headers = { causationId: runId };
	const facts: IOutboxWriteInput[] = [];
	const name = runEventOf(ending.outcome);
	const errorCode = errorCodeOfEnding(ending);
	if (name) {
		facts.push({
			name,
			aggregateType: HUBSTAFF_SYNC_RUN_AGGREGATE_TYPE,
			aggregateId: runId,
			data: {
				runId,
				integrationId: input.integrationId,
				hubstaffOrganizationId: input.hubstaffOrganizationId ?? null,
				outcome: ending.outcome,
				full: input.full !== false,
				start: input.start,
				end: input.end,
				counts: variables.counts ?? {},
				issues: (variables.issues?.length ?? 0) + (variables.issuesNotListed ?? 0),
				...(errorCode ? { errorCode } : {})
			},
			headers,
			...scope
		});
	}
	if (ending.authorizationExpired) {
		facts.push({
			name: HubstaffSyncEvent.AUTHORIZATION_EXPIRED,
			aggregateType: HUBSTAFF_CONNECTION_AGGREGATE_TYPE,
			aggregateId: input.integrationId,
			data: { integrationId: input.integrationId, runId },
			headers,
			...scope
		});
	}
	return facts;
}

/** The code of the error a run ended on: a refused authorization has its own, as an API answer gives it. */
export function errorCodeOfEnding(ending: IHubstaffRunEnding): string | undefined {
	if (ending.errorCode) {
		return ending.errorCode;
	}
	return ending.outcome === HubstaffRunOutcome.AUTHORIZATION_EXPIRED
		? HubstaffErrorCode.AUTHORIZATION_EXPIRED
		: undefined;
}

/** The key that sends a connection's failure notice once per recipient and day (UTC). */
export function failureNoticeKeyOf(integrationId: ID, at: Date): string {
	return `hubstaff:sync-failed:${integrationId}:${at.toISOString().slice(0, 10)}`;
}

/** The count of each ORM's manager: MikroORM's takes the conditions, TypeORM's takes them as `where`. */
interface OutboxCounter {
	count(entity: typeof EventOutbox, conditions: Record<string, unknown>): Promise<number>;
}

/** Whether the outbox holds a fact of this name about this aggregate, read through a transaction's manager. */
async function isOnOutbox(manager: unknown, orm: MultiORMEnum | undefined, fact: IOutboxWriteInput): Promise<boolean> {
	const where = {
		tenantId: fact.tenantId,
		aggregateType: fact.aggregateType,
		aggregateId: fact.aggregateId,
		eventName: fact.name
	};
	const counter = manager as OutboxCounter;
	const count =
		orm === MultiORMEnum.MikroORM
			? await counter.count(EventOutbox, where)
			: await counter.count(EventOutbox, { where });
	return count > 0;
}

/**
 * Tells what a run's end means beyond the run: facts on the event outbox for automation rules and webhooks, and, for
 * a run that failed, one Inbox notice a day per connection to the people who may change the organization's
 * integrations.
 */
@Injectable()
export class HubstaffSyncEvents {
	private readonly logger = new Logger(HubstaffSyncEvents.name);

	constructor(
		private readonly _outbox: EventOutboxService,
		private readonly _notifications: NotificationDispatcher,
		@Optional() private readonly _dataSource?: DataSource
	) {}

	/**
	 * Appends a run's end facts through the step's own manager, in one transaction, and sends the failure notice. A
	 * fact that cannot be written fails the step, which is tried again; a notice that cannot be sent is logged.
	 *
	 * With `once`, the facts are appended only while the run's own fact is not on the outbox, read in the same
	 * transaction: the facts of a run's end are written together, so that fact tells whether all of them were. An
	 * attempt stopped after writing them and before keeping that it did is then tried again without telling the end
	 * twice. The notice is sent either way: its key sends it once a day.
	 */
	async runEnded(
		input: IHubstaffSyncRunInput,
		context: IOperationStepContext,
		variables: IHubstaffSyncRunVariables,
		ending: IHubstaffRunEnding,
		options: { once?: boolean } = {}
	): Promise<void> {
		const facts = runEndFacts(input, context.operationId, variables, ending);
		if (facts.length) {
			await this.append(context, facts, options.once === true);
		}
		if (
			ending.outcome === HubstaffRunOutcome.FAILED ||
			ending.outcome === HubstaffRunOutcome.AUTHORIZATION_EXPIRED
		) {
			await this.tellFailure(input, context.operationId, ending);
		}
	}

	private async append(context: IOperationStepContext, facts: IOutboxWriteInput[], once: boolean): Promise<void> {
		const run = facts.find((fact) => fact.aggregateType === HUBSTAFF_SYNC_RUN_AGGREGATE_TYPE);
		const each = async (manager: unknown) => {
			if (once && run && (await isOnOutbox(manager, context.orm, run))) {
				return;
			}
			for (const fact of facts) {
				await this._outbox.append(manager as never, fact);
			}
		};
		if (context.orm === MultiORMEnum.MikroORM) {
			await context.manager.transactional((em) => each(em));
			return;
		}
		await context.manager.transaction((manager) => each(manager));
	}

	/** One notice per recipient, connection and day, whatever the number of runs that failed that day. */
	private async tellFailure(input: IHubstaffSyncRunInput, runId: ID, ending: IHubstaffRunEnding): Promise<void> {
		try {
			const recipients = await this.integrationEditorsOf(input.organizationId, input.tenantId);
			if (!recipients.length) {
				return;
			}
			// Another run helps nothing while Hubstaff refuses the authorization, expired by this run or before it
			const refused = ending.outcome === HubstaffRunOutcome.AUTHORIZATION_EXPIRED;
			await this._notifications.notify({
				category: HUBSTAFF_SYNC_FAILED_CATEGORY,
				recipients: recipients.map((employeeId) => ({ employeeId })),
				// The organization whose integration it is: a connection is no record type of its own
				record: { recordType: BaseEntityEnum.Organization, recordId: input.organizationId },
				title: refused ? 'Hubstaff refused the connection: authorize it again' : 'A Hubstaff sync run failed',
				body: refused
					? 'Runs import nothing until the connection is authorized again from the Hubstaff integration page.'
					: `Run ${runId} stopped${ending.errorCode ? ` (${ending.errorCode})` : ''}. What it imported stays; start a run again from the Hubstaff integration page.`,
				dedupeKey: failureNoticeKeyOf(input.integrationId, new Date()),
				tenantId: input.tenantId,
				organizationId: input.organizationId
			});
		} catch (error) {
			this.logger.warn(
				`The failure of Hubstaff sync run ${runId} was not told to anybody: ${(error as Error)?.message ?? error}`
			);
		}
	}

	/** The organization's active employees whose role may change its integrations. */
	private async integrationEditorsOf(organizationId: ID, tenantId: ID): Promise<ID[]> {
		if (!this._dataSource) {
			return [];
		}
		const employees = await this._dataSource.manager.find(Employee, {
			where: {
				organizationId,
				tenantId,
				isActive: true,
				isArchived: false,
				user: {
					isActive: true,
					role: { rolePermissions: { permission: HUBSTAFF_SYNC_NOTICE_PERMISSION, enabled: true } }
				}
			},
			select: { id: true }
		});
		return employees.map(({ id }) => id as ID);
	}
}
