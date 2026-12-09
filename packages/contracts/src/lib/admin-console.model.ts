import { IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { JobExecutionStatus } from './job-execution.model';
import { RecurrenceFrequency } from './recurrence.model';

/**
 * The administration console: what the installation operator and the tenant administrator read and change.
 *
 * Rows of installation scope (jobs, workers, error groups, health) carry no tenant and are read only through the
 * operator's routes; tenant rows carry the tenant and, where a row belongs to one organization, the organization.
 */

// ------------------------------------------------------------------ enums

/** Where a request to run a job now stands. */
export enum AdminJobRunRequestStatus {
	/** Written by an operator; no process has taken it yet. */
	PENDING = 'PENDING',
	/** A process that holds the job took it and asked the scheduler to run the job now. */
	TAKEN = 'TAKEN',
	/** The run it started is recorded in the ledger. */
	DONE = 'DONE',
	/** Refused: another run of the job was live, or the job is not registered on any process. */
	REFUSED = 'REFUSED'
}

/** The kind of process a heartbeat comes from. */
export enum AdminProcessKind {
	API = 'API',
	WORKER = 'WORKER'
}

/** Where an error occurrence comes from. */
export enum AdminErrorKind {
	/** A request answered with status 500 or above. */
	HTTP = 'HTTP',
	/** A failed run of a scheduled job. */
	JOB = 'JOB',
	/** A delivery or queued job that exhausted its attempts. */
	DELIVERY = 'DELIVERY'
}

/** Where an error group stands in the operator's hands. */
export enum AdminErrorStatus {
	NEW = 'NEW',
	SEEN = 'SEEN',
	/** Reopened to `NEW` when it occurs again in a later release. */
	RESOLVED = 'RESOLVED',
	/** Keeps counting, never alerts. */
	IGNORED = 'IGNORED'
}

/** A health signal the console samples. */
export enum AdminHealthSignal {
	DATABASE_LATENCY = 'DATABASE_LATENCY',
	CACHE_LATENCY = 'CACHE_LATENCY',
	QUEUE_STORE_LATENCY = 'QUEUE_STORE_LATENCY',
	FILE_STORAGE_LATENCY = 'FILE_STORAGE_LATENCY',
	REALTIME_CONNECTIONS = 'REALTIME_CONNECTIONS',
	JOB_CONSECUTIVE_FAILURES = 'JOB_CONSECUTIVE_FAILURES',
	WORKERS_LOST = 'WORKERS_LOST',
	QUEUE_WAITING = 'QUEUE_WAITING',
	OUTBOX_BACKLOG = 'OUTBOX_BACKLOG',
	WEBHOOK_BACKLOG = 'WEBHOOK_BACKLOG',
	EMAIL_FAILURES = 'EMAIL_FAILURES',
	EMAIL_PENDING = 'EMAIL_PENDING',
	ERROR_RATE_PER_MINUTE = 'ERROR_RATE_PER_MINUTE',
	HOURS_SINCE_GOOD_BACKUP = 'HOURS_SINCE_GOOD_BACKUP',
	DISK_FREE_PERCENT = 'DISK_FREE_PERCENT',
	ACTIVE_SESSIONS = 'ACTIVE_SESSIONS',
	FAILED_SIGN_INS = 'FAILED_SIGN_INS'
}

/** The state of a signal at one sample; `WARN` and `DOWN` are also the severities of a threshold. */
export enum AdminHealthStatus {
	OK = 'OK',
	WARN = 'WARN',
	DOWN = 'DOWN'
}

/** Raw samples are rolled up into hourly ones after seven days. */
export enum AdminHealthSampleResolution {
	RAW = 'RAW',
	HOUR = 'HOUR'
}

/** How a threshold compares a sampled value with its own. */
export enum AdminHealthThresholdOperator {
	GT = 'GT',
	LT = 'LT'
}

export enum AdminBackupKind {
	TENANT = 'TENANT',
	INSTALLATION = 'INSTALLATION'
}

export enum AdminBackupTrigger {
	SCHEDULED = 'SCHEDULED',
	MANUAL = 'MANUAL',
	/** Taken before a restore into the same tenant, so a failed restore can be rolled back. */
	SAFETY = 'SAFETY',
	DRILL = 'DRILL'
}

export enum AdminBackupStatus {
	RUNNING = 'RUNNING',
	/** Its manifest verified; only a verified backup counts as a copy. */
	VERIFIED = 'VERIFIED',
	FAILED = 'FAILED',
	/** Removed from the target by rotation or by a person; the row stays as the record. */
	DELETED = 'DELETED'
}

export enum AdminRestoreMode {
	NEW_TENANT = 'NEW_TENANT',
	SAME_TENANT = 'SAME_TENANT',
	ORGANIZATION = 'ORGANIZATION',
	DRILL = 'DRILL'
}

export enum AdminSetupWizardStatus {
	OPEN = 'OPEN',
	COMPLETED = 'COMPLETED',
	DISMISSED = 'DISMISSED'
}

/** Where one step of the setup wizard stands. */
export enum AdminSetupStepStatus {
	MISSING = 'MISSING',
	DONE = 'DONE',
	SKIPPED = 'SKIPPED',
	FAILED = 'FAILED',
	NOT_APPLICABLE = 'NOT_APPLICABLE'
}

/** What a checklist step asks the user to do. */
export enum AdminChecklistStepKind {
	CREATE_RECORD = 'CREATE_RECORD',
	CHANGE_SETTING = 'CHANGE_SETTING',
	OPEN_PAGE = 'OPEN_PAGE',
	START_TOUR = 'START_TOUR',
	READ_HELP_ITEM = 'READ_HELP_ITEM',
	RUN_REPORT = 'RUN_REPORT'
}

/** How a checklist step was ticked. */
export enum AdminChecklistProgressSource {
	EVENT = 'EVENT',
	MANUAL = 'MANUAL'
}

export enum AdminTourProgressStatus {
	STARTED = 'STARTED',
	FINISHED = 'FINISHED',
	DISMISSED = 'DISMISSED'
}

export enum AdminHelpItemKind {
	LINK = 'LINK',
	ARTICLE = 'ARTICLE',
	TOUR = 'TOUR',
	VIDEO = 'VIDEO'
}

/**
 * The layers a menu is arranged in, above the shipped arrangement. Only `ROLE` and `PROFILE` are rows of their
 * own: the tenant layer lives in the tenant's interface preferences and the user layer in the user's.
 */
export enum AdminNavigationLayer {
	TENANT = 'TENANT',
	ROLE = 'ROLE',
	PROFILE = 'PROFILE',
	USER = 'USER'
}

/** What a home tile opens. */
export enum AdminHomeTileKind {
	LIST = 'LIST',
	CREATE_FORM = 'CREATE_FORM',
	REPORT = 'REPORT',
	DASHBOARD = 'DASHBOARD',
	ADDRESS = 'ADDRESS'
}

export enum AdminTranslationProposalStatus {
	PENDING = 'PENDING',
	ACCEPTED = 'ACCEPTED',
	REJECTED = 'REJECTED'
}

/** Who proposed a translation: a person, or the AI suggestion, which stays a proposal until a person accepts it. */
export enum AdminTranslationProposalSource {
	USER = 'USER',
	AI = 'AI'
}

/** How a translation override changed. */
export enum AdminTranslationChange {
	SAVED = 'SAVED',
	IMPORTED = 'IMPORTED',
	RESET = 'RESET'
}

export enum AdminProfilerTargetKind {
	ROUTE = 'ROUTE',
	JOB = 'JOB'
}

export enum AdminProfilerSessionStatus {
	RUNNING = 'RUNNING',
	/** Stopped by a person before its end. */
	STOPPED = 'STOPPED',
	/** Stopped by itself at its end, 15 minutes at most after it started. */
	EXPIRED = 'EXPIRED'
}

export enum AdminConfigSnapshotTrigger {
	MANUAL = 'MANUAL',
	/** Taken before a wizard proposal, a translation import or a promotion is applied. */
	AUTO = 'AUTO'
}

/** What the administrator assistant explains. */
export enum AdminAssistantSubjectType {
	JOB_RUN = 'JOB_RUN',
	DEAD_LETTER = 'DEAD_LETTER',
	ERROR_GROUP = 'ERROR_GROUP',
	ALERT = 'ALERT',
	BACKUP = 'BACKUP'
}

/** The outbound channel a demo installation captured instead of sending. */
export enum AdminDemoCaptureChannel {
	EMAIL = 'EMAIL',
	SMS = 'SMS',
	WEBHOOK = 'WEBHOOK'
}

// ------------------------------------------------------------------ scopes

/** The tenant, and the organization when there is one, a contribution is asked about. */
export interface IAdminTenantScope {
	tenantId: ID;
	organizationId?: ID | null;
}

/** A tenant scope read for one user, for what is computed per user (menu counts, checklists). */
export interface IAdminUserScope extends IAdminTenantScope {
	userId: ID;
}

// ------------------------------------------------------------------ jobs, workers and queues

/** Per job: last run, next run and success over 14 days, maintained from the run ledger on each run. */
export interface IAdminJobSummary extends IBasePerTenantAndOrganizationEntityModel {
	jobId: string;
	jobName: string;
	ownerPlugin?: string | null;
	/** The schedule the job declares: a cron expression or `every:<ms>`. */
	scheduleDeclared?: string | null;
	lastRunAt?: Date | null;
	lastStatus?: JobExecutionStatus | null;
	lastDurationMs?: number | null;
	nextRunAt?: Date | null;
	runs14d: number;
	failures14d: number;
	consecutiveFailures: number;
}

/** The operator's pause and schedule override of one job. */
export interface IAdminJobControl extends IBasePerTenantAndOrganizationEntityModel {
	jobId: string;
	paused: boolean;
	/** A cron expression or `every:<ms>`; the declared schedule applies while it is empty. */
	scheduleOverride?: string | null;
	reason?: string | null;
	changedById?: ID | null;
	/** Raised on every change; a change made against an older version is refused with 409. */
	version: number;
}

/** A request to run a job now, taken by the process that holds the job. */
export interface IAdminJobRunRequest extends IBasePerTenantAndOrganizationEntityModel {
	jobId: string;
	requestedById?: ID | null;
	status: AdminJobRunRequestStatus;
	takenByNode?: string | null;
	/** The ledger row of the run it started. */
	executionId?: ID | null;
	idempotencyKey?: string | null;
}

/** A job a process has registered, as its heartbeat reports it. */
export interface IAdminHeartbeatJob {
	jobId: string;
	jobName: string;
	schedule?: string | null;
	/** The queue the job runs on; none when it runs inline. */
	queueName?: string | null;
	enabled: boolean;
	running: boolean;
}

/** One queue's counts, as the heartbeat of a process that serves it reports them. */
export interface IAdminHeartbeatQueue {
	name: string;
	waiting: number;
	active: number;
	delayed: number;
	completed: number;
	failed: number;
	oldestWaitingMs?: number | null;
	perMinute: number;
}

/** A plugin a process loaded, as its heartbeat reports it. */
export interface IAdminHeartbeatPlugin {
	name: string;
	version?: string | null;
	source?: string | null;
	enabled: boolean;
}

/** A process's latest report; a process silent for 2 minutes is shown as lost. */
export interface IAdminWorkerHeartbeat extends IBasePerTenantAndOrganizationEntityModel {
	nodeId: string;
	processKind: AdminProcessKind;
	release?: string | null;
	startedAt: Date;
	lastSeenAt: Date;
	jobs?: IAdminHeartbeatJob[] | null;
	queues?: IAdminHeartbeatQueue[] | null;
	plugins?: IAdminHeartbeatPlugin[] | null;
}

// ------------------------------------------------------------------ error log

/** A fingerprinted kind of error: error type, normalised message and top frames. */
export interface IAdminErrorGroup extends IBasePerTenantAndOrganizationEntityModel {
	/** SHA-256, hex. */
	fingerprint: string;
	kind: AdminErrorKind;
	errorType: string;
	message: string;
	routeOrJob?: string | null;
	status: AdminErrorStatus;
	resolvedInRelease?: string | null;
	firstSeenAt: Date;
	lastSeenAt: Date;
	count: number;
	tenantsAffected: number;
	releases?: string[] | null;
}

/**
 * One time an error happened. Secrets, tokens, cookies and request bodies are stripped before it is stored, and the
 * stack is cut at 4 KB; a tenant administrator reads the occurrences of their own tenant without the stack.
 */
export interface IAdminErrorOccurrence extends IBasePerTenantAndOrganizationEntityModel {
	groupId: ID;
	occurredAt: Date;
	traceId?: string | null;
	userId?: ID | null;
	httpStatus?: number | null;
	method?: string | null;
	path?: string | null;
	recordType?: string | null;
	recordId?: string | null;
	jobExecutionId?: ID | null;
	deadLetterId?: ID | null;
	release?: string | null;
	stack?: string | null;
}

// ------------------------------------------------------------------ health

export interface IAdminHealthSample extends IBasePerTenantAndOrganizationEntityModel {
	signal: AdminHealthSignal;
	/** The process that measured it; none for a signal of the whole installation. */
	nodeId?: string | null;
	sampledAt: Date;
	value: number;
	status: AdminHealthStatus;
	detail?: JsonData | null;
	resolution: AdminHealthSampleResolution;
}

/** A rule on a signal: an alert opens when the rule holds for `durationMinutes`. */
export interface IAdminHealthThreshold extends IBasePerTenantAndOrganizationEntityModel {
	signal: AdminHealthSignal;
	operator: AdminHealthThresholdOperator;
	value: number;
	durationMinutes: number;
	severity: AdminHealthStatus;
	/** User ids notified by inbox and email. */
	recipients?: ID[] | null;
	enabled: boolean;
	/** One of the thresholds the console ships. */
	isDefault: boolean;
}

export interface IAdminHealthAlert extends IBasePerTenantAndOrganizationEntityModel {
	thresholdId: ID;
	openedAt: Date;
	closedAt?: Date | null;
	peakValue: number;
	notifiedAt?: Date | null;
}

// ------------------------------------------------------------------ backups and restore

/** The tenant's backup policy, held in the tenant settings `admin.backup.*`. */
export interface IAdminBackupPolicy {
	schedule: IAdminBackupSchedule;
	/** How many verified copies are kept; pinned copies are kept besides. */
	copies: number;
	/** The backup target key; empty means the tenant's file storage. */
	target: string;
	encrypt: boolean;
	includeFiles: boolean;
}

/** When a backup is taken, at `time` (`HH:mm`) in the tenant's time zone, on the platform's recurrence cadences. */
export interface IAdminBackupSchedule {
	frequency: RecurrenceFrequency;
	interval?: number;
	dayOfMonth?: number | null;
	time: string;
}

/** One record type of a backup manifest. */
export interface IAdminBackupManifestEntry {
	recordType: string;
	count: number;
	/** SHA-256 of the record type's rows, hex. */
	checksum: string;
}

/** One file of a backup that includes files, stored at `files/<provider>/<key>` in the archive. */
export interface IAdminBackupManifestFile {
	recordType: string;
	recordId: string;
	provider: string;
	key: string;
	sizeBytes: number;
	/** SHA-256 of the file's bytes, hex. */
	checksum: string;
	/** The provider could not read the file; a backup with a missing file does not verify. */
	missing?: boolean;
}

export interface IAdminBackupManifest {
	entries: IAdminBackupManifestEntry[];
	files?: IAdminBackupManifestFile[];
	fileCount?: number;
	fileBytes?: number;
}

/** The register of one stored archive; the run that made it is a platform operation. */
export interface IAdminBackup extends IBasePerTenantAndOrganizationEntityModel {
	kind: AdminBackupKind;
	trigger: AdminBackupTrigger;
	status: AdminBackupStatus;
	operationId?: ID | null;
	startedAt: Date;
	finishedAt?: Date | null;
	sizeBytes?: number | null;
	objectKey?: string | null;
	release?: string | null;
	schemaVersion?: string | null;
	manifest?: IAdminBackupManifest | null;
	includesFiles: boolean;
	/** The reference of the tenant key the archive is encrypted with; never the key. */
	keyRef?: string | null;
	pinned: boolean;
	error?: string | null;
}

/** One record type of a restore preview: what the backup would add back, change back or remove. */
export interface IAdminRestorePreviewEntry {
	recordType: string;
	added: number;
	changed: number;
	removed: number;
	samples?: JsonData[];
}

/** One restore; its status and progress are read from its operation. */
export interface IAdminRestore extends IBasePerTenantAndOrganizationEntityModel {
	backupId: ID;
	mode: AdminRestoreMode;
	targetTenantId: ID;
	safetyBackupId?: ID | null;
	operationId: ID;
	preview?: IAdminRestorePreviewEntry[] | null;
	report?: JsonData | null;
	startedById?: ID | null;
}

/** One difference a drill found between the restored records and the manifest. */
export interface IAdminRestoreDrillDifference {
	recordType: string;
	expected: number;
	restored: number;
	checksumMatches: boolean;
}

/** The report of one restore drill. */
export interface IAdminRestoreDrill extends IBasePerTenantAndOrganizationEntityModel {
	backupId: ID;
	restoreId?: ID | null;
	operationId: ID;
	durationMs?: number | null;
	differences?: IAdminRestoreDrillDifference[] | null;
	recordsRestored?: number | null;
}

// ------------------------------------------------------------------ setup wizard

export interface IAdminSetupStepState {
	key: string;
	status: AdminSetupStepStatus;
	appliedAt?: Date | null;
	/** Why the step failed, kept with the steps already applied. */
	error?: string | null;
}

/** The answers that describe a tenant, visible and editable by its administrators. */
export interface IAdminPersona {
	industry?: string | null;
	size?: string | null;
	/** How the tenant earns: hourly, fixed price, subscriptions, goods. */
	earnsBy?: string[];
	/** What it wants to do first: track time, invoice, sell, make, support customers. */
	firstGoals?: string[];
}

/** What the persona answers propose; applied only on confirmation. */
export interface IAdminPersonaProposal {
	featureCodes: string[];
	checklistKeys: string[];
	navigationPreset?: string | null;
}

export interface IAdminSetupState extends IBasePerTenantAndOrganizationEntityModel {
	wizardStatus: AdminSetupWizardStatus;
	steps: IAdminSetupStepState[];
	persona?: IAdminPersona | null;
	proposal?: IAdminPersonaProposal | null;
	version: number;
}

// ------------------------------------------------------------------ checklists, tours and help

export interface IAdminChecklistStep {
	key: string;
	kind: AdminChecklistStepKind;
	/** The record type, setting key, route, tour id, help item id or report key the step is about. */
	target: string;
	title: string;
	order: number;
	/** Completed once for the whole tenant rather than per user. */
	shared?: boolean;
	hidden?: boolean;
	/** The event that ticks the step, `<aggregate>.<action>`; a step without one is ticked by hand. */
	completedBy?: string | null;
}

export interface IAdminChecklist extends IBasePerTenantAndOrganizationEntityModel {
	key: string;
	ownerPlugin?: string | null;
	title: string;
	steps: IAdminChecklistStep[];
	/** The roles the checklist is assigned to; every role when empty. */
	roleIds?: ID[] | null;
	isCustom: boolean;
	enabled: boolean;
}

/** One ticked step: per user, or once for the tenant (`userKey` `*`) for a shared step. */
export interface IAdminChecklistProgress extends IBasePerTenantAndOrganizationEntityModel {
	checklistId: ID;
	userId?: ID | null;
	/** The `userId`, or `*` for a shared step; written with it so one step is one row on every database. */
	userKey: string;
	stepKey: string;
	doneAt: Date;
	source: AdminChecklistProgressSource;
}

export interface IAdminTourStep {
	/** The named anchor a page declares. */
	anchor: string;
	title: string;
	text: string;
	position?: string | null;
	nextOnClick?: boolean;
	/** The condition to continue, as the tour editor writes it. */
	condition?: string | null;
}

export interface IAdminTour extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	pageKey: string;
	steps: IAdminTourStep[];
	nextTourId?: ID | null;
	/** The role ids it is published to; everyone when empty. */
	audience?: ID[] | null;
	published: boolean;
	/** Whether a record created during the tour is kept when it ends. */
	keepRecord: boolean;
	version: number;
}

export interface IAdminTourProgress extends IBasePerTenantAndOrganizationEntityModel {
	tourId: ID;
	userId: ID;
	stepIndex: number;
	status: AdminTourProgressStatus;
}

export interface IAdminHelpItem extends IBasePerTenantAndOrganizationEntityModel {
	pageKey: string;
	kind: AdminHelpItemKind;
	title: string;
	url?: string | null;
	articleId?: ID | null;
	order: number;
}

// ------------------------------------------------------------------ navigation

/** A link added to a menu or to the app switcher: an internal route or an address. */
export interface IAdminNavigationLink {
	title: string;
	route?: string | null;
	url?: string | null;
	newWindow?: boolean;
	icon?: string | null;
}

/** One entry of an arranged menu; an entry hidden by a permission, a feature or a page gate is never shown. */
export interface IAdminNavigationEntry {
	key: string;
	order: number;
	label?: string | null;
	group?: string | null;
	separator?: boolean;
	link?: IAdminNavigationLink | null;
}

export interface IAdminNavigationGroup {
	key: string;
	label: string;
	order: number;
}

export interface IAdminNavigationMenu {
	entries: IAdminNavigationEntry[];
	groups?: IAdminNavigationGroup[];
}

export interface IAdminNavigationHeaderItem extends IAdminNavigationEntry {
	hidden?: boolean;
}

/** The help and user menus of the header. */
export interface IAdminNavigationHeader {
	help?: IAdminNavigationHeaderItem[];
	user?: IAdminNavigationHeaderItem[];
}

export interface IAdminHomeTile {
	key: string;
	kind: AdminHomeTileKind;
	title: string;
	/** The list, form, report or dashboard key, or the address. */
	target: string;
	order: number;
	showCount?: boolean;
}

export interface IAdminNavigationHome {
	tiles: IAdminHomeTile[];
}

/** The arrangement of one role or access profile; the tenant and user layers live in their preferences. */
export interface IAdminNavigationLayout extends IBasePerTenantAndOrganizationEntityModel {
	layer: AdminNavigationLayer;
	subjectId: ID;
	menu?: IAdminNavigationMenu | null;
	header?: IAdminNavigationHeader | null;
	home?: IAdminNavigationHome | null;
	/** Falls back to the next layer when the user may not reach it. */
	landingRoute?: string | null;
	appLinks?: IAdminNavigationLink[] | null;
	version: number;
}

// ------------------------------------------------------------------ translations

export interface IAdminTranslationOverride extends IBasePerTenantAndOrganizationEntityModel {
	language: string;
	key: string;
	value: string;
	/** A short hash of the shipped text the override was written against, to show it changed since. */
	shippedHash?: string | null;
	updatedById?: ID | null;
}

export interface IAdminTranslationProposal extends IBasePerTenantAndOrganizationEntityModel {
	language: string;
	key: string;
	proposedValue: string;
	status: AdminTranslationProposalStatus;
	proposedById?: ID | null;
	reviewedById?: ID | null;
	source: AdminTranslationProposalSource;
}

/**
 * A record field's text in one language, for record types without translation tables of their own. The product
 * family keeps its translation tables, and the translation editor reads both.
 */
export interface ITranslatedValue extends IBasePerTenantAndOrganizationEntityModel {
	entityType: string;
	entityId: ID;
	field: string;
	language: string;
	value: string;
}

/** An interface language a tenant offers; the languages an organization works in stay where they are. */
export interface IAdminTenantLanguage extends IBasePerTenantAndOrganizationEntityModel {
	language: string;
	enabled: boolean;
	isDefault: boolean;
}

// ------------------------------------------------------------------ telemetry

/** The tenant's usage choices, held in the tenant settings `admin.telemetry.*`. */
export interface IAdminTelemetryChoices {
	/** Share anonymous usage with the installation's report. */
	shareUsage: boolean;
	/** Share the persona answers with the installation's report. */
	sharePersona: boolean;
}

// ------------------------------------------------------------------ operations, profiler, snapshots, assistant, demo

export interface IAdminProfilerTarget {
	kind: AdminProfilerTargetKind;
	/** The route (`GET /api/invoices`) or the job id. */
	key: string;
}

export interface IAdminProfilerSlowQuery {
	sql: string;
	durationMs: number;
	plan?: string | null;
}

export interface IAdminProfilerSample {
	target: IAdminProfilerTarget;
	durationMs: number;
	queryCount: number;
	queryTimeMs: number;
	slowQueries?: IAdminProfilerSlowQuery[];
}

export interface IAdminIndexSuggestion {
	table: string;
	columns: string[];
	reason: string;
}

export interface IAdminProfilerSession extends IBasePerTenantAndOrganizationEntityModel {
	targets: IAdminProfilerTarget[];
	startedAt: Date;
	endsAt: Date;
	status: AdminProfilerSessionStatus;
	samples?: IAdminProfilerSample[] | null;
	suggestions?: IAdminIndexSuggestion[] | null;
}

/** One configuration item of a snapshot area, without business records or secrets. */
export interface IAdminConfigItem {
	key: string;
	value: JsonData;
}

export interface IAdminConfigSnapshotArea {
	key: string;
	items: IAdminConfigItem[];
}

export interface IAdminConfigSnapshot extends IBasePerTenantAndOrganizationEntityModel {
	label: string;
	trigger: AdminConfigSnapshotTrigger;
	/** The area keys the snapshot holds. */
	areas: string[];
	/** The captured areas, or none when they are stored at `objectKey` for their size. */
	content?: IAdminConfigSnapshotArea[] | null;
	objectKey?: string | null;
	release?: string | null;
	/** The signature of the exported file, hex. */
	signature?: string | null;
	expiresAt?: Date | null;
}

/** A next step the assistant proposes; an operation runs only after a person confirms it. */
export interface IAdminAssistantProposal {
	title: string;
	operationKey?: string | null;
	input?: JsonData | null;
}

export interface IAdminAssistantFinding extends IBasePerTenantAndOrganizationEntityModel {
	subjectType: AdminAssistantSubjectType;
	subjectId: ID;
	explanation: string;
	proposals?: IAdminAssistantProposal[] | null;
	askedById?: ID | null;
	model?: string | null;
}

export interface IAdminDemoCapture extends IBasePerTenantAndOrganizationEntityModel {
	channel: AdminDemoCaptureChannel;
	recipient: string;
	subject?: string | null;
	payload?: JsonData | null;
}

// ------------------------------------------------------------------ contributions
// What other plugins declare to the console in code. Each declaration is named by a stable key, `<domain>.<name>`,
// and is read only for tenants whose `featureCode`, when it names one, is on.

/** A step a plugin adds to the setup wizard. */
export interface IAdminSetupStepContribution {
	readonly key: string;
	/** The translation key of the step's title. */
	readonly title: string;
	readonly order: number;
	readonly featureCode?: string;
	/** The page that completes the step, when it is completed elsewhere. */
	readonly route?: string;
	isComplete(scope: IAdminTenantScope): Promise<boolean>;
	isNotApplicable?(scope: IAdminTenantScope): Promise<boolean>;
	/** Applies the step's answers; called at most once per answer, however often it is submitted. */
	apply?(scope: IAdminTenantScope, input: JsonData): Promise<void>;
}

/** A checklist a plugin ships; an administrator may reorder, hide and add steps to it. */
export interface IAdminChecklistContribution {
	readonly key: string;
	readonly title: string;
	readonly featureCode?: string;
	/** The role names it is assigned to by default; every role when left out. */
	readonly roles?: readonly string[];
	readonly steps: readonly IAdminChecklistStep[];
}

/** What a reference seed would add, or added: only the records that are missing. */
export interface IAdminReferenceSeedResult {
	readonly key: string;
	/** Records per record type. */
	readonly records: Readonly<Record<string, number>>;
	readonly error?: string;
}

/** The reference records a plugin seeds for a tenant: statuses, types, priorities, default roles, templates. */
export interface IAdminReferenceSeedContribution {
	readonly key: string;
	readonly featureCode?: string;
	preview(scope: IAdminTenantScope): Promise<IAdminReferenceSeedResult>;
	seed(scope: IAdminTenantScope): Promise<IAdminReferenceSeedResult>;
}

/** A count shown on a menu entry, computed per user, cached for 60 s and refreshed by the events it names. */
export interface IAdminCountContribution {
	readonly key: string;
	/** The menu entry the count is shown on. */
	readonly menuKey: string;
	readonly featureCode?: string;
	/** Shown only to users holding it. */
	readonly permission?: string;
	/** The events that refresh the count, `<aggregate>.<action>`. */
	readonly refreshOn?: readonly string[];
	count(scope: IAdminUserScope): Promise<number>;
}

/** The outcome of one configuration item applied by a promotion; a failed item never stops the others. */
export interface IAdminConfigApplyResult {
	readonly key: string;
	readonly applied: boolean;
	readonly error?: string;
}

/** A configuration area a plugin owns: custom fields, workflows, numbering series, templates, automation rules. */
export interface IAdminConfigAreaContribution {
	readonly key: string;
	readonly title: string;
	readonly featureCode?: string;
	capture(scope: IAdminTenantScope): Promise<IAdminConfigItem[]>;
	/** Applies each item through the owner's normal validation. */
	apply(scope: IAdminTenantScope, items: readonly IAdminConfigItem[]): Promise<IAdminConfigApplyResult[]>;
}

/** What the owner of a job says about its failures, for the administrator assistant. */
export interface IAdminJobHint {
	readonly jobId: string;
	readonly ownerPlugin: string;
	/** A pattern the last error is matched against; the hint applies to every failure when left out. */
	readonly errorPattern?: string;
	readonly explanation: string;
	/** A catalogue operation the hint proposes. */
	readonly operationKey?: string;
}

/** A text field of a record type that holds a value per enabled language. */
export interface IAdminTranslatableField {
	readonly entityType: string;
	readonly field: string;
	/** The permission that edits the record; the translated values are edited with it. */
	readonly permission?: string;
}

// ------------------------------------------------------------------ events

/** The events the console appends to the event outbox. */
export const ADMIN_CONSOLE_EVENT_NAMES = {
	JOB_FAILED: 'admin.job.failed',
	JOB_RECOVERED: 'admin.job.recovered',
	ALERT_OPENED: 'admin.alert.opened',
	ALERT_CLOSED: 'admin.alert.closed',
	ERROR_GROUP_NEW: 'admin.error_group.new',
	ERROR_GROUP_REOPENED: 'admin.error_group.reopened',
	BACKUP_FINISHED: 'admin.backup.finished',
	BACKUP_FAILED: 'admin.backup.failed',
	RESTORE_FINISHED: 'admin.restore.finished',
	RESTORE_FAILED: 'admin.restore.failed',
	DRILL_FINISHED: 'admin.drill.finished',
	SETUP_COMPLETED: 'admin.setup.completed',
	CHECKLIST_COMPLETED: 'admin.checklist.completed',
	TRANSLATION_CHANGED: 'admin.translation.changed'
} as const;

export type AdminConsoleEventName = (typeof ADMIN_CONSOLE_EVENT_NAMES)[keyof typeof ADMIN_CONSOLE_EVENT_NAMES];

export interface IAdminJobFailedEvent {
	jobId: string;
	jobName: string;
	executionId: ID;
	consecutiveFailures: number;
	lastError?: string | null;
}

export interface IAdminJobRecoveredEvent {
	jobId: string;
	jobName: string;
	executionId: ID;
	/** How many runs in a row had failed before this one succeeded. */
	failuresBefore: number;
}

export interface IAdminAlertEvent {
	alertId: ID;
	thresholdId: ID;
	signal: AdminHealthSignal;
	severity: AdminHealthStatus;
	value: number;
	openedAt: Date | string;
	closedAt?: Date | string | null;
}

/** A new or reopened error group; never the stack. */
export interface IAdminErrorGroupEvent {
	groupId: ID;
	fingerprint: string;
	kind: AdminErrorKind;
	errorType: string;
	message: string;
	release?: string | null;
}

export interface IAdminBackupEvent {
	backupId: ID;
	kind: AdminBackupKind;
	trigger: AdminBackupTrigger;
	status: AdminBackupStatus;
	sizeBytes?: number | null;
	error?: string | null;
}

export interface IAdminRestoreEvent {
	restoreId: ID;
	backupId: ID;
	mode: AdminRestoreMode;
	targetTenantId: ID;
	error?: string | null;
}

export interface IAdminDrillFinishedEvent {
	drillId: ID;
	backupId: ID;
	durationMs: number;
	recordsRestored: number;
	/** True when every record type and checksum matched the manifest. */
	complete: boolean;
}

export interface IAdminSetupCompletedEvent {
	setupStateId: ID;
	completedAt: Date | string;
}

export interface IAdminChecklistCompletedEvent {
	checklistId: ID;
	checklistKey: string;
	/** The user who completed it; none for a checklist of shared steps. */
	userId?: ID | null;
}

export interface IAdminTranslationChangedEvent {
	language: string;
	keys: string[];
	change: AdminTranslationChange;
}

/** The payload each console event carries. */
export interface IAdminConsoleEventPayloads {
	[ADMIN_CONSOLE_EVENT_NAMES.JOB_FAILED]: IAdminJobFailedEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.JOB_RECOVERED]: IAdminJobRecoveredEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.ALERT_OPENED]: IAdminAlertEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.ALERT_CLOSED]: IAdminAlertEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.ERROR_GROUP_NEW]: IAdminErrorGroupEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.ERROR_GROUP_REOPENED]: IAdminErrorGroupEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.BACKUP_FINISHED]: IAdminBackupEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.BACKUP_FAILED]: IAdminBackupEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.RESTORE_FINISHED]: IAdminRestoreEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.RESTORE_FAILED]: IAdminRestoreEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.DRILL_FINISHED]: IAdminDrillFinishedEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.SETUP_COMPLETED]: IAdminSetupCompletedEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.CHECKLIST_COMPLETED]: IAdminChecklistCompletedEvent;
	[ADMIN_CONSOLE_EVENT_NAMES.TRANSLATION_CHANGED]: IAdminTranslationChangedEvent;
}
