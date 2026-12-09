import { ID } from './base-entity.model';
import { IIntegrationEntitySetting, IIntegrationMap, IntegrationEntity } from './integration.model';
import {
	IIntegrationSyncEventPayloads,
	IIntegrationSyncRuns,
	INTEGRATION_SYNC_AGGREGATE_TYPE,
	INTEGRATION_SYNC_EVENT_NAMES,
	INTEGRATION_SYNC_LIMITS,
	INTEGRATION_SYNC_OPERATION_TYPES,
	INTEGRATION_SYNC_RUNS,
	ISyncIssue,
	ISyncJob,
	ISyncMapping,
	ISyncRun,
	ISyncRunStart,
	ISyncValueMap,
	IntegrationSyncEventName,
	SyncConflictRule,
	SyncDirection,
	SyncExternalScopeKind,
	SyncIssueKind,
	SyncIssueResolution,
	SyncIssueStatus,
	SyncRunTrigger,
	SyncValueKind
} from './integration-sync.model';
import { OperationStatus } from './operation.model';

const TENANT_ID = '5b0e7c10-0000-4000-8000-000000000001';
const ACME_EU = '5b0e7c10-0000-4000-8000-000000000002';
const JIRA_CONNECTION = '5b0e7c10-0000-4000-8000-000000000003';
const WEBSITE_PROJECT = '5b0e7c10-0000-4000-8000-000000000004';
const MARIE = '5b0e7c10-0000-4000-8000-000000000005';
const SCOPE = { tenantId: TENANT_ID, organizationId: ACME_EU };

/** One payload per event: a name without a payload, or a payload of the wrong shape, does not compile. */
const SAMPLE_EVENTS: { [Name in IntegrationSyncEventName]: IIntegrationSyncEventPayloads[Name] } = {
	'integration_sync.run.completed': { runId: 'op-1', integrationId: JIRA_CONNECTION, entitySettingId: 'es-1' },
	'integration_sync.run.failed': { runId: 'op-2', integrationId: JIRA_CONNECTION },
	'integration_sync.issue.opened': {
		issueId: 'issue-1',
		integrationId: JIRA_CONNECTION,
		runId: 'op-2',
		kind: SyncIssueKind.CONFLICT,
		recordType: 'task',
		recordId: 'task-1'
	}
};

/** The stored columns of the plan and the enums whose values they hold. */
const STORED_ENUMS: Array<{ column: string; width: number; values: string[] }> = [
	{ column: 'integration_entity_setting.direction', width: 4, values: Object.values(SyncDirection) },
	{ column: 'integration_entity_setting.conflictRule', width: 16, values: Object.values(SyncConflictRule) },
	{ column: 'integration_sync_mapping.externalScopeKind', width: 16, values: Object.values(SyncExternalScopeKind) },
	{ column: 'integration_sync_mapping.direction', width: 16, values: Object.values(SyncDirection) },
	{ column: 'integration_sync_value_map.kind', width: 32, values: Object.values(SyncValueKind) },
	{ column: 'integration_sync_value_map.direction', width: 4, values: Object.values(SyncDirection) },
	{ column: 'integration_sync_issue.kind', width: 10, values: Object.values(SyncIssueKind) },
	{ column: 'integration_sync_issue.status', width: 10, values: Object.values(SyncIssueStatus) },
	{ column: 'integration_sync_issue.resolution', width: 16, values: Object.values(SyncIssueResolution) }
];

describe('shared sync record contracts', () => {
	it('fits every stored enum value in the width of its column', () => {
		const tooWide = STORED_ENUMS.flatMap(({ column, width, values }) =>
			values.filter((value) => value.length > width).map((value) => `${column}: ${value}`)
		);

		expect(tooWide).toEqual([]);
	});

	it('keeps the conflict resolutions the existing issue trackers record, in upper case', () => {
		const recordedToday = ['kept_external', 'kept_platform', 'superseded'];

		expect(Object.values(SyncIssueResolution)).toEqual(recordedToday.map((value) => value.toUpperCase()));
	});

	it('gives every sync event one payload of ids, named integration_sync.*', () => {
		const names = Object.values(INTEGRATION_SYNC_EVENT_NAMES);

		expect(Object.keys(SAMPLE_EVENTS).sort()).toEqual([...names].sort());
		for (const name of names) {
			expect(name).toMatch(/^integration_sync\.[a-z_]+\.[a-z_]+$/);
		}
	});

	it('runs a sync as a core operation owned by the connection, and keeps the limits the specification states', () => {
		expect(INTEGRATION_SYNC_OPERATION_TYPES).toEqual({
			SYNC: 'INTEGRATION_SYNC',
			CONTRACT_SUITE: 'INTEGRATION_CONTRACT_SUITE'
		});
		expect(INTEGRATION_SYNC_AGGREGATE_TYPE).toBe('integration_tenant');
		expect(INTEGRATION_SYNC_LIMITS).toEqual({
			issueValueMaxBytes: 8192,
			failedRunsBeforePause: 10,
			minimumIntervalMinutes: 5,
			maximumIntervalMinutes: 1440
		});
		expect(INTEGRATION_SYNC_RUNS).toBe('INTEGRATION_SYNC_RUNS');
	});

	it('reads an existing entity setting as a job whose columns are all empty', () => {
		const existing: IIntegrationEntitySetting = {
			...SCOPE,
			id: 'es-1',
			integrationId: JIRA_CONNECTION,
			entity: IntegrationEntity.TASK,
			sync: true
		};
		const job: ISyncJob = {
			...SCOPE,
			id: existing.id,
			integrationId: existing.integrationId,
			entity: existing.entity,
			sync: existing.sync,
			direction: existing.direction,
			schedule: existing.schedule,
			conflictRule: existing.conflictRule,
			pausedAt: existing.pausedAt
		};
		const baseline: IIntegrationMap = {
			...SCOPE,
			sourceId: 'WEB-42',
			gauzyId: 'task-1',
			integrationId: JIRA_CONNECTION,
			syncedFields: { status: 'In progress' },
			syncedAt: new Date('2026-11-29T09:00:00.000Z')
		};

		expect(job.direction).toBeUndefined();
		expect(job.pausedAt).toBeUndefined();
		expect(baseline.syncedFields).toEqual({ status: 'In progress' });
	});

	it('types a run, a mapping, a value map and an issue the way the screens list them', () => {
		const run: ISyncRun = {
			id: 'op-1',
			integrationId: JIRA_CONNECTION,
			status: OperationStatus.COMPLETED,
			trigger: SyncRunTrigger.SCHEDULE,
			entitySettingId: 'es-1',
			full: false,
			cursor: '2026-11-29T09:00:00Z',
			counts: [{ entity: 'task', created: 3, updated: 12, skipped: 1, failed: 0 }]
		};
		const mapping: ISyncMapping = {
			...SCOPE,
			integrationId: JIRA_CONNECTION,
			externalScopeKind: SyncExternalScopeKind.PROJECT,
			externalScopeId: '10001',
			externalScopeKey: 'WEB',
			recordType: 'organization_project',
			recordId: WEBSITE_PROJECT,
			direction: SyncDirection.BOTH,
			scopeOptions: { issueTypes: ['Bug', 'Story'] },
			syncEnabled: true
		};
		const status: ISyncValueMap = {
			...SCOPE,
			integrationId: JIRA_CONNECTION,
			mappingId: 'mapping-1',
			kind: SyncValueKind.STATUS,
			externalValue: 'In Review',
			platformValue: 'in-review',
			direction: SyncDirection.IN
		};
		const conflict: ISyncIssue = {
			...SCOPE,
			integrationId: JIRA_CONNECTION,
			operationId: run.id,
			entity: 'task',
			recordType: 'task',
			recordId: 'task-1',
			sourceId: 'WEB-42',
			field: 'status',
			kind: SyncIssueKind.CONFLICT,
			syncedValue: 'todo',
			platformValue: 'in-progress',
			externalValue: 'done',
			status: SyncIssueStatus.RESOLVED,
			resolution: SyncIssueResolution.KEPT_PLATFORM,
			resolvedByUserId: MARIE
		};

		expect(run.counts[0].updated).toBe(12);
		expect(mapping.externalScopeKey).toBe('WEB');
		expect(status.kind).toBe('STATUS');
		expect(conflict.resolution).toBe('KEPT_PLATFORM');
	});

	it('types the one port every connector reports its runs and issues through', async () => {
		const reported: string[] = [];
		const runs: IIntegrationSyncRuns = {
			start: async (input: ISyncRunStart): Promise<ID> => {
				reported.push(`start ${input.trigger}`);
				return 'op-3';
			},
			progress: async (runId, progress) => {
				reported.push(`progress ${runId} ${progress.cursor}`);
			},
			issue: async (runId, issue) => {
				reported.push(`issue ${runId} ${issue.kind} ${issue.sourceId}`);
				return 'issue-2';
			},
			finish: async (runId, outcome) => {
				reported.push(`finish ${runId} ${outcome.succeeded}`);
			}
		};

		const runId = await runs.start({
			...SCOPE,
			integrationId: JIRA_CONNECTION,
			trigger: SyncRunTrigger.REPORTED,
			full: true
		});
		await runs.progress(runId, { cursor: 'page-2' });
		await runs.issue(runId, { entity: 'task', recordType: 'task', sourceId: 'WEB-7', kind: SyncIssueKind.ERROR });
		await runs.finish(runId, { succeeded: true, counts: [] });

		expect(reported).toEqual([
			'start REPORTED',
			'progress op-3 page-2',
			'issue op-3 ERROR WEB-7',
			'finish op-3 true'
		]);
	});
});
