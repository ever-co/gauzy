import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { OperationStatus } from './operation.model';

/**
 * Shared sync records: the jobs, runs, mappings, value maps and issues every connector reports into, the kit's
 * connectors and the existing integrations alike, whether or not the integration hub is loaded.
 *
 * A sync job is a connection's existing per-entity sync setting (`integration_entity_setting`), whose `sync` switch
 * stays its one on and off; a run is an operation of type {@link INTEGRATION_SYNC_OPERATION_TYPES.SYNC} owned by the
 * connection (`integration_tenant`), so one connection runs one job at a time. Entity names are free text: a kit
 * connector syncs entities the core `IntegrationEntity` list does not name.
 */

// ------------------------------------------------------------------ enums

/** Which way records move. Stored in four characters. */
export enum SyncDirection {
	/** From the outside service into the platform. */
	IN = 'IN',
	/** From the platform to the outside service. */
	OUT = 'OUT',
	BOTH = 'BOTH'
}

/** Which value stays when a field changed on both sides since they last agreed. */
export enum SyncConflictRule {
	PLATFORM_WINS = 'PLATFORM_WINS',
	REMOTE_WINS = 'REMOTE_WINS',
	NEWEST_WINS = 'NEWEST_WINS',
	/** The change waits as an open conflict until a person chooses a side. */
	ASK = 'ASK'
}

/**
 * The outside scope a mapping ties to a platform record. Connectors add their own kinds, so a mapping stores any
 * text of up to 16 characters; these are the kinds the existing issue trackers use.
 */
export enum SyncExternalScopeKind {
	PROJECT = 'PROJECT',
	TEAM = 'TEAM',
	BOARD = 'BOARD'
}

/** The kind of value a value map translates. Connectors add their own kinds, of up to 32 characters. */
export enum SyncValueKind {
	STATUS = 'STATUS',
	TYPE = 'TYPE',
	PRIORITY = 'PRIORITY'
}

/** What went wrong with one record. */
export enum SyncIssueKind {
	/** A write failed. */
	ERROR = 'ERROR',
	/** A field changed on both sides to different values. */
	CONFLICT = 'CONFLICT'
}

/** Where an issue stands. */
export enum SyncIssueStatus {
	OPEN = 'OPEN',
	/** Sent again; a new issue opens if it fails again. */
	RETRIED = 'RETRIED',
	RESOLVED = 'RESOLVED',
	IGNORED = 'IGNORED'
}

/** How a conflict ended; the values the existing issue trackers record, in upper case. */
export enum SyncIssueResolution {
	/** The outside value, applied when the conflict was found, stays. */
	KEPT_EXTERNAL = 'KEPT_EXTERNAL',
	/** The platform value was written back, and sent out where the job sends changes out. */
	KEPT_PLATFORM = 'KEPT_PLATFORM',
	/** A later conflict on the same record and field replaced it. */
	SUPERSEDED = 'SUPERSEDED'
}

/** What started a run. */
export enum SyncRunTrigger {
	SCHEDULE = 'SCHEDULE',
	MANUAL = 'MANUAL',
	/** An outside event or a platform event the job listens to. */
	EVENT = 'EVENT',
	/** A person asked to sync one record again. */
	RESYNC = 'RESYNC',
	/** An existing integration ran on its own schedule and reported the run. */
	REPORTED = 'REPORTED'
}

/** What a run did to one record. */
export enum SyncRecordOutcome {
	CREATED = 'CREATED',
	UPDATED = 'UPDATED',
	SKIPPED = 'SKIPPED',
	FAILED = 'FAILED'
}

// ------------------------------------------------------------------ constants

/** The operation types of the core operation runtime that sync runs and contract-suite runs are. */
export const INTEGRATION_SYNC_OPERATION_TYPES = {
	SYNC: 'INTEGRATION_SYNC',
	CONTRACT_SUITE: 'INTEGRATION_CONTRACT_SUITE'
} as const;

/** The aggregate a run belongs to: the connection, so a connection has one live run at a time. */
export const INTEGRATION_SYNC_AGGREGATE_TYPE = 'integration_tenant';

export const INTEGRATION_SYNC_LIMITS = {
	/** The largest synced, platform or outside value an issue keeps, in bytes. */
	issueValueMaxBytes: 8192,
	/** Failed runs in a row after which a kit connector's job is paused. */
	failedRunsBeforePause: 10,
	/** The shortest schedule a job may have. */
	minimumIntervalMinutes: 5,
	/** The longest schedule a job may have: daily. */
	maximumIntervalMinutes: 1440
} as const;

// ------------------------------------------------------------------ jobs

/** When a job runs. Without an interval it runs on events or by hand only. */
export interface ISyncSchedule {
	/** Minutes between runs, from {@link INTEGRATION_SYNC_LIMITS.minimumIntervalMinutes} to daily. */
	intervalMinutes?: number;
	/** Whether outside and platform events start a run as well. */
	onEvents?: boolean;
}

/** One field a job maps between the two sides. */
export interface ISyncFieldMap {
	platformField: string;
	externalField: string;
	/** Defaults to the job's direction. */
	direction?: SyncDirection;
}

/**
 * The sync job columns of a connection's entity setting. All of them are empty on every existing setting, which then
 * syncs exactly as it does today.
 */
export interface ISyncJobSettings {
	direction?: SyncDirection | null;
	schedule?: ISyncSchedule | null;
	nextRunAt?: Date | null;
	conflictRule?: SyncConflictRule | null;
	fieldMap?: ISyncFieldMap[] | null;
	/**
	 * Set after {@link INTEGRATION_SYNC_LIMITS.failedRunsBeforePause} failed runs in a row: always for a kit
	 * connector's job, and for an existing integration's job only while the organization turned on pausing failing
	 * syncs.
	 */
	pausedAt?: Date | null;
	consecutiveFailures?: number;
	/** The operation of the latest run. */
	lastOperationId?: ID | null;
}

/** A sync job: a connection's entity setting read with its job columns. */
export interface ISyncJob extends IBasePerTenantAndOrganizationEntityModel, ISyncJobSettings {
	/** The connection (`integration_tenant`). */
	integrationId: ID;
	entity: string;
	/** The existing switch, which stays the job's one on and off. */
	sync: boolean;
	lastRun?: ISyncRun;
	openIssueCount?: number;
}

// ------------------------------------------------------------------ runs

/** What a run did to the records of one entity. */
export interface ISyncRunCounts {
	entity: string;
	created: number;
	updated: number;
	skipped: number;
	failed: number;
}

/** The input of a sync operation. */
export interface ISyncRunInput {
	trigger: SyncRunTrigger;
	entitySettingId?: ID | null;
	mappingId?: ID | null;
	/** Every record, rather than the ones changed since the cursor. */
	full?: boolean;
	/** The record a resync sends again. */
	recordType?: string;
	recordId?: ID;
}

/** The result of a sync operation. */
export interface ISyncRunResult {
	counts: ISyncRunCounts[];
}

/** A run: a sync operation as the screens list it. */
export interface ISyncRun extends ISyncRunInput {
	/** The operation's id. */
	id: ID;
	/** The connection. */
	integrationId: ID;
	status: OperationStatus;
	startedAt?: Date | null;
	finishedAt?: Date | null;
	/** Where a resumed run continues. */
	cursor?: string | null;
	counts: ISyncRunCounts[];
	lastError?: string | null;
}

// ------------------------------------------------------------------ mappings, value maps, issues

/** An outside project, team or board tied to a platform record. */
export interface ISyncMapping extends IBasePerTenantAndOrganizationEntityModel {
	/** The connection. */
	integrationId: ID;
	entitySettingId?: ID | null;
	/** A {@link SyncExternalScopeKind} or a kind a connector adds. */
	externalScopeKind: string;
	externalScopeId: string;
	externalScopeKey?: string | null;
	externalScopeName?: string | null;
	recordType: string;
	recordId: ID;
	direction: SyncDirection;
	/** Choices of the scope, such as the issue types it takes. */
	scopeOptions?: Record<string, unknown> | null;
	syncEnabled: boolean;
	lastImportedAt?: Date | null;
	cursor?: string | null;
	lastError?: string | null;
}

/** How one outside value translates to a platform value, for a whole connection or for one mapping. */
export interface ISyncValueMap extends IBasePerTenantAndOrganizationEntityModel {
	integrationId: ID;
	/** Set when the translation belongs to one mapping only. */
	mappingId?: ID | null;
	/** A {@link SyncValueKind} or a kind a connector adds. */
	kind: string;
	externalValue: string;
	externalLabel?: string | null;
	platformValue: string;
	direction: SyncDirection;
}

/** One record that failed to sync or conflicted. */
export interface ISyncIssue extends IBasePerTenantAndOrganizationEntityModel {
	integrationId: ID;
	mappingId?: ID | null;
	/** The run's operation. */
	operationId?: ID | null;
	entity: string;
	recordType: string;
	recordId?: ID | null;
	/** The record's key on the outside service. */
	sourceId: string;
	field?: string | null;
	kind: SyncIssueKind;
	message?: string | null;
	/** The value both sides last agreed on. */
	syncedValue?: string | null;
	platformValue?: string | null;
	externalValue?: string | null;
	/** The change that writes the platform value back. */
	platformPatch?: string | null;
	status: SyncIssueStatus;
	resolution?: SyncIssueResolution | null;
	resolvedAt?: Date | null;
	resolvedByUserId?: ID | null;
}

// ------------------------------------------------------------------ the runs port

/** Starts a run for a connection. */
export interface ISyncRunStart extends ISyncRunInput {
	tenantId: ID;
	organizationId: ID;
	/** The connection. */
	integrationId: ID;
	/** Who asked, for a manual run or a resync. */
	requestedByUserId?: ID | null;
}

/** How far a run got. */
export interface ISyncRunProgress {
	cursor?: string | null;
	counts?: ISyncRunCounts[];
}

/** One record a run could not write, or found in conflict. */
export type ISyncIssueReport = Pick<
	ISyncIssue,
	| 'entity'
	| 'recordType'
	| 'recordId'
	| 'sourceId'
	| 'field'
	| 'kind'
	| 'message'
	| 'syncedValue'
	| 'platformValue'
	| 'externalValue'
	| 'platformPatch'
	| 'mappingId'
>;

/** How a run ended. */
export interface ISyncRunFinish {
	succeeded: boolean;
	counts: ISyncRunCounts[];
	error?: string | null;
}

/**
 * The injection token of {@link IIntegrationSyncRuns}, bound by core to its sync service, so every connector reports
 * its runs and issues through one place whether or not the integration hub is loaded.
 */
export const INTEGRATION_SYNC_RUNS = 'INTEGRATION_SYNC_RUNS';

/** The one place connectors report runs and issues through. */
export interface IIntegrationSyncRuns {
	/**
	 * @returns The run's operation id. A connection that already has a live run is refused.
	 */
	start(input: ISyncRunStart): Promise<ID>;
	progress(runId: ID, progress: ISyncRunProgress): Promise<void>;
	/**
	 * @returns The issue's id. An open issue on the same record and field is superseded by the new one.
	 */
	issue(runId: ID, issue: ISyncIssueReport): Promise<ID>;
	finish(runId: ID, outcome: ISyncRunFinish): Promise<void>;
}

// ------------------------------------------------------------------ events

/** The events core appends to the event outbox for runs and issues. */
export const INTEGRATION_SYNC_EVENT_NAMES = {
	RUN_COMPLETED: 'integration_sync.run.completed',
	RUN_FAILED: 'integration_sync.run.failed',
	ISSUE_OPENED: 'integration_sync.issue.opened'
} as const;

export type IntegrationSyncEventName = (typeof INTEGRATION_SYNC_EVENT_NAMES)[keyof typeof INTEGRATION_SYNC_EVENT_NAMES];

export interface ISyncRunEvent {
	runId: ID;
	integrationId: ID;
	entitySettingId?: ID | null;
}

export interface ISyncIssueOpenedEvent {
	issueId: ID;
	integrationId: ID;
	runId?: ID | null;
	kind: SyncIssueKind;
	recordType: string;
	recordId?: ID | null;
}

/** The payload of each sync event: ids only. */
export interface IIntegrationSyncEventPayloads {
	[INTEGRATION_SYNC_EVENT_NAMES.RUN_COMPLETED]: ISyncRunEvent;
	[INTEGRATION_SYNC_EVENT_NAMES.RUN_FAILED]: ISyncRunEvent;
	[INTEGRATION_SYNC_EVENT_NAMES.ISSUE_OPENED]: ISyncIssueOpenedEvent;
}
