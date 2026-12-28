import {
	AdminJobRunRequestStatus,
	AdminProcessKind,
	DeadLetterStatus,
	IAdminHeartbeatJob,
	ID,
	JobExecutionStatus,
	JobTrigger,
	JsonData
} from '@gauzy/contracts';

/**
 * The console's answers as they arrive over HTTP (`@gauzy/plugin-admin-console`, `/api/admin/*`). Every instant is an
 * ISO text here, not a `Date`, which is why these are not the entity interfaces of `@gauzy/contracts`.
 */

/** An instant as JSON carries it. */
export type IsoDate = string;

export interface IPage<T> {
	items: T[];
	total: number;
}

// ------------------------------------------------------------------ jobs

/** A job's last outcome and its counts over 14 days. */
export interface IConsoleJobSummary {
	jobId: string;
	jobName: string;
	ownerPlugin?: string | null;
	/** A cron expression or `every:<ms>`. */
	scheduleDeclared?: string | null;
	lastRunAt?: IsoDate | null;
	lastStatus?: JobExecutionStatus | null;
	lastDurationMs?: number | null;
	nextRunAt?: IsoDate | null;
	runs14d: number;
	failures14d: number;
	consecutiveFailures: number;
}

/** The operator's pause of a job; a job nobody controlled reads as not paused, at version 0. */
export interface IConsoleJobControl {
	jobId: string;
	paused: boolean;
	reason?: string | null;
	changedById?: ID | null;
	/** Stated with every change: a change made against an older version is refused with 409. */
	version: number;
	updatedAt?: IsoDate;
}

/** A request to run a job now. */
export interface IConsoleRunRequest {
	id: ID;
	jobId: string;
	status: AdminJobRunRequestStatus;
	requestedById?: ID | null;
	createdAt?: IsoDate;
}

export interface IConsoleJob {
	jobId: string;
	/** None until the summary is first built from the run ledger. */
	summary: IConsoleJobSummary | null;
	control: IConsoleJobControl;
	/** The run asked for that no process has taken yet. */
	pendingRunRequest: IConsoleRunRequest | null;
}

/** One attempt of a job, from the run ledger. */
export interface IConsoleJobRun {
	id: ID;
	jobId: string;
	trigger: JobTrigger;
	status: JobExecutionStatus;
	attemptCount: number;
	startedAt: IsoDate;
	finishedAt?: IsoDate | null;
	durationMs?: number | null;
	nodeId?: string | null;
	lastError?: string | null;
	/** The job's own counters. */
	metadata?: JsonData | null;
	/** The operator whose request started it; none for a run nobody asked for. */
	requestedById?: ID | null;
}

export interface IConsoleJobRunsQuery {
	status?: JobExecutionStatus | null;
	trigger?: JobTrigger | null;
	startedAfter?: Date | null;
	startedBefore?: Date | null;
	limit?: number;
	offset?: number;
}

/** A pause or a resume, why, and the version it was made against. */
export interface IConsoleJobControlChange {
	paused: boolean;
	reason: string;
	version: number;
}

// ------------------------------------------------------------------ workers and queues

export interface IConsoleWorker {
	nodeId: string;
	processKind: AdminProcessKind;
	release?: string | null;
	startedAt: IsoDate;
	lastSeenAt: IsoDate;
	/** Silent for two minutes or more; its jobs are then the ones it reported last. */
	lost: boolean;
	jobs: IAdminHeartbeatJob[];
	queues: string[];
}

/** On queues, or inline: without a queue store each process runs its background work itself. */
export type ConsoleQueueMode = 'QUEUED' | 'INLINE';

/** Counted, or why the counts are unknown: only another process serves the queue, or the store did not answer. */
export type ConsoleQueueCountsState = 'COUNTED' | 'NOT_VISIBLE' | 'UNREACHABLE';

export interface IConsoleQueueCounts {
	waiting: number;
	active: number;
	delayed: number;
	completed: number;
	failed: number;
	oldestWaitingMs: number | null;
	/** Unknown while no consumer of the queue collects metrics. */
	perMinute: number | null;
}

export interface IConsoleQueue {
	name: string;
	servedBy: string[];
	state: ConsoleQueueCountsState;
	counts: IConsoleQueueCounts | null;
}

export interface IConsoleBacklogCount {
	pending: number;
	failing: number;
	oldestAt: IsoDate | null;
}

export interface IConsoleConsumerBacklog extends IConsoleBacklogCount {
	consumerKey: string;
}

export interface IConsoleEndpointBacklog extends IConsoleBacklogCount {
	subscriptionId: ID;
	tenantId: ID | null;
}

export interface IConsoleQueues {
	mode: ConsoleQueueMode;
	/** The instant the counts were read: an age is this minus an `oldestAt`. */
	readAt: IsoDate;
	queues: IConsoleQueue[];
	backlog: {
		outbox: IConsoleBacklogCount & { consumers: IConsoleConsumerBacklog[] };
		webhooks: IConsoleBacklogCount & { endpoints: IConsoleEndpointBacklog[] };
	};
}

// ------------------------------------------------------------------ failed jobs (dead letters)

/** One job that exhausted its attempts. */
export interface IConsoleDeadLetter {
	id: ID;
	tenantId: ID | null;
	organizationId: ID | null;
	queueName: string;
	jobId: string | null;
	jobName: string;
	status: DeadLetterStatus;
	attemptCount: number;
	failedAt: IsoDate;
	lastError: string | null;
	payloadSize: number;
	replayedAt: IsoDate | null;
	replayedByUserId: ID | null;
	discardedAt: IsoDate | null;
	discardedReason: string | null;
	discardedByUserId: ID | null;
}

/** One dead letter with its payload and failure detail; the API masks every secret in them. */
export interface IConsoleDeadLetterDetail extends IConsoleDeadLetter {
	payload: JsonData | null;
	metadata: JsonData | null;
}

export interface IConsoleDeadLettersQuery {
	queueName?: string | null;
	jobName?: string | null;
	status?: DeadLetterStatus | null;
	failedAfter?: Date | null;
	failedBefore?: Date | null;
	limit?: number;
	offset?: number;
}

/** A letter a replay or a discard refused, and why. */
export interface IConsoleBulkFailure {
	index: number;
	id?: ID;
	code: string;
	message: string;
}

/** What became of a selection: the letters changed, and the ones refused. */
export interface IConsoleBulkResult {
	total: number;
	succeededCount: number;
	failedCount: number;
	failed: IConsoleBulkFailure[];
}
