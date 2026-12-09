import {
	AdminJobRunRequestStatus,
	IAdminJobControl,
	IAdminJobRunRequest,
	IAdminJobSummary,
	ID,
	IJobExecution,
	IJobExecutionFindInput
} from '@gauzy/contracts';

/** Who asked for a run: the operator of the run request that started it, none for a run nobody asked for. */
export interface IAdminJobRunRequester {
	requestedById?: ID | null;
}

/**
 * One attempt of a job, as the jobs pages read the ledger: the run's own fields, without its scope columns, and the
 * operator whose run request started it, for the first attempt of a manual run.
 */
export type IAdminJobRun = IAdminJobRunRequester &
	Pick<
		IJobExecution,
		| 'id'
		| 'jobId'
		| 'jobName'
		| 'trigger'
		| 'status'
		| 'attemptCount'
		| 'startedAt'
		| 'finishedAt'
		| 'durationMs'
		| 'nodeId'
		| 'lastError'
		| 'metadata'
	>;

/** How a read of a job's runs is narrowed: by status, trigger and start, newest first, a page at a time. */
export type IAdminJobRunsFilter = Pick<
	IJobExecutionFindInput,
	'status' | 'trigger' | 'startedAfter' | 'startedBefore' | 'limit' | 'offset'
>;

/** A job's summary as the jobs pages read it. */
export type IAdminJobSummaryView = Pick<
	IAdminJobSummary,
	| 'jobId'
	| 'jobName'
	| 'ownerPlugin'
	| 'scheduleDeclared'
	| 'lastRunAt'
	| 'lastStatus'
	| 'lastDurationMs'
	| 'nextRunAt'
	| 'runs14d'
	| 'failures14d'
	| 'consecutiveFailures'
	| 'updatedAt'
>;

/**
 * The operator's control of a job. A job nobody controlled yet reads as not paused, with no override, at version 0:
 * the first change states version 0.
 */
export type IAdminJobControlView = Pick<
	IAdminJobControl,
	'jobId' | 'paused' | 'scheduleOverride' | 'reason' | 'changedById' | 'version' | 'updatedAt'
>;

/** A request to run a job now, as the jobs pages read it. */
export type IAdminJobRunRequestView = Pick<
	IAdminJobRunRequest,
	'id' | 'jobId' | 'status' | 'requestedById' | 'takenByNode' | 'executionId' | 'createdAt' | 'updatedAt'
>;

/**
 * What became of a request a process took: the run it started is in the ledger (`DONE`, with the row of its first
 * attempt), or the run never started because another run held the job (`REFUSED`, with no row).
 */
export type IAdminJobRunRequestOutcome =
	| { status: AdminJobRunRequestStatus.DONE; executionId: ID }
	| { status: AdminJobRunRequestStatus.REFUSED; executionId: null };

/** What the console states about a job a process declares, when it refreshes the job's summary. */
export interface IAdminDeclaredJob {
	jobId: string;
	jobName?: string;
	ownerPlugin?: string | null;
	/** A cron expression or `every:<ms>`. */
	schedule?: string | null;
	nextRunAt?: Date | null;
}

/** A job as the jobs list and the job page read it. */
export interface IAdminJob {
	jobId: string;
	/** None until the summary is first built from the ledger. */
	summary: IAdminJobSummaryView | null;
	control: IAdminJobControlView;
	/** The run asked for and not taken by a process yet. */
	pendingRunRequest: IAdminJobRunRequestView | null;
}
