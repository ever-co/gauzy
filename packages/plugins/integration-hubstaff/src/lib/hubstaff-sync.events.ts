import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { EntityManager as MikroOrmEntityManager, LockMode } from '@mikro-orm/core';
import { isBetterSqlite3, isSqlite } from '@gauzy/config';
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
	Operation,
	registerNotificationCategories
} from '@gauzy/core';
import { IHubstaffSyncRunInput, IHubstaffSyncRunVariables } from './hubstaff-sync-run.definition';

/** The aggregate of a run's facts: the run, by its id. */
export const HUBSTAFF_SYNC_RUN_AGGREGATE_TYPE = 'hubstaff_sync_run';
/** The aggregate of a connection's facts: the connection, by its id. */
export const HUBSTAFF_CONNECTION_AGGREGATE_TYPE = 'hubstaff_connection';
/** The header naming the end of a run that its facts tell (see `HubstaffSyncEvents.runEnded`). */
export const HUBSTAFF_RUN_END_HEADER = 'hubstaffRunEndId';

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
 * ids, days and counts only: no credential and no record a run imported. An end with an id names it in their headers.
 */
export function runEndFacts(
	input: IHubstaffSyncRunInput,
	runId: ID,
	variables: IHubstaffSyncRunVariables,
	ending: IHubstaffRunEnding,
	endId?: ID
): IOutboxWriteInput[] {
	const scope = { tenantId: input.tenantId, organizationId: input.organizationId };
	const headers = { causationId: runId, ...(endId ? { [HUBSTAFF_RUN_END_HEADER]: endId } : {}) };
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

/**
 * The headers of an outbox row, as each database gives them back (SQLite keeps them as text), or undefined when they
 * are not an object.
 */
function headersOf(headers: unknown): Record<string, unknown> | undefined {
	let parsed = headers;
	if (typeof headers === 'string') {
		try {
			parsed = JSON.parse(headers);
		} catch {
			return undefined;
		}
	}
	const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
	return isObject ? (parsed as Record<string, unknown>) : undefined;
}

/**
 * The facts of this end of a run that the outbox does not hold yet, read through a transaction's manager once the
 * run's row is locked: a worker that took the run over waits for the read and the appends that follow it, then finds
 * them. A database without row locks (SQLite) runs one write at a time. Each aggregate the facts are about is read (a
 * run has few facts, one per telling, and a connection one per expiry), and each fact is matched by its name and the
 * end it names.
 *
 * @param manager The manager of the transaction the facts are appended in.
 * @param orm The ORM of that manager.
 * @param runId The run the facts tell the end of.
 * @param facts The end's facts.
 * @param endId The end's id, as its facts carry it.
 */
async function factsNotOnOutbox(
	manager: unknown,
	orm: MultiORMEnum | undefined,
	runId: ID,
	facts: IOutboxWriteInput[],
	endId: ID
): Promise<IOutboxWriteInput[]> {
	const locks = !isSqlite() && !isBetterSqlite3();
	const aggregates = new Map(
		facts.map(({ tenantId, aggregateType, aggregateId }) => [
			`${aggregateType}:${aggregateId}`,
			{ tenantId, aggregateType, aggregateId }
		])
	);
	const told = new Set<string>();
	const tell = (key: string, rows: Array<{ eventName?: string; headers?: unknown }>) => {
		for (const row of rows) {
			if (headersOf(row.headers)?.[HUBSTAFF_RUN_END_HEADER] === endId) {
				told.add(`${key}:${row.eventName}`);
			}
		}
	};
	if (orm === MultiORMEnum.MikroORM) {
		const em = manager as MikroOrmEntityManager;
		if (locks) {
			await em.findOne(Operation, { id: runId } as never, { lockMode: LockMode.PESSIMISTIC_WRITE });
		}
		for (const [key, where] of aggregates) {
			tell(key, await em.find(EventOutbox, where as never, { fields: ['eventName', 'headers'] as never }));
		}
	} else {
		const typeOrm = manager as EntityManager;
		if (locks) {
			await typeOrm.findOne(Operation, { where: { id: runId }, lock: { mode: 'pessimistic_write' } });
		}
		for (const [key, where] of aggregates) {
			const select = { id: true, eventName: true, headers: true };
			tell(key, await typeOrm.find(EventOutbox, { where, select }));
		}
	}
	return facts.filter((fact) => !told.has(`${fact.aggregateType}:${fact.aggregateId}:${fact.name}`));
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
	 * An end with an id (`endId`, kept with the run before its facts are written) is told once: its facts name it, and
	 * each is appended only while the outbox holds no fact of its name about its aggregate that names the end, read in
	 * the same transaction under the run's lock. An attempt stopped after writing them and before keeping that it did
	 * is then tried again without telling the end twice, and a failure told before under the same name, by an attempt
	 * or before an operator's retry, is another telling. The notice is sent either way: its key sends it once a day.
	 */
	async runEnded(
		input: IHubstaffSyncRunInput,
		context: IOperationStepContext,
		variables: IHubstaffSyncRunVariables,
		ending: IHubstaffRunEnding,
		options: { endId?: ID } = {}
	): Promise<void> {
		const facts = runEndFacts(input, context.operationId, variables, ending, options.endId);
		if (facts.length) {
			await this.append(context, facts, options.endId);
		}
		if (
			ending.outcome === HubstaffRunOutcome.FAILED ||
			ending.outcome === HubstaffRunOutcome.AUTHORIZATION_EXPIRED
		) {
			await this.tellFailure(input, context.operationId, ending);
		}
	}

	private async append(context: IOperationStepContext, facts: IOutboxWriteInput[], endId?: ID): Promise<void> {
		const each = async (manager: unknown) => {
			const missing = endId
				? await factsNotOnOutbox(manager, context.orm, context.operationId, facts, endId)
				: facts;
			for (const fact of missing) {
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
