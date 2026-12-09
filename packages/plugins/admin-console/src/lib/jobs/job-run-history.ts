import { JobExecutionStatus, JobTrigger } from '@gauzy/contracts';

/**
 * How the ledger's attempts add up to runs.
 *
 * The ledger writes one row per attempt: a run that failed and was retried twice is three rows, the second and third
 * with the trigger `RETRY`. A run is counted once, by its first attempt, and its outcome is that of its last attempt.
 * A skipped tick (`SKIPPED_OVERLAP`) never ran and is no attempt.
 */

/** The statuses of an attempt that ran, or is running. */
export const ATTEMPT_STATUSES: readonly JobExecutionStatus[] = [
	JobExecutionStatus.RUNNING,
	JobExecutionStatus.SUCCEEDED,
	JobExecutionStatus.FAILED,
	JobExecutionStatus.CANCELLED
];

/** The statuses of an attempt that ran and ended. */
export const FINISHED_STATUSES: readonly JobExecutionStatus[] = [
	JobExecutionStatus.SUCCEEDED,
	JobExecutionStatus.FAILED,
	JobExecutionStatus.CANCELLED
];

/** The triggers of a run's first attempt. */
export const FIRST_ATTEMPT_TRIGGERS: readonly JobTrigger[] = [
	JobTrigger.SCHEDULED,
	JobTrigger.MANUAL,
	JobTrigger.FAN_OUT
];

/**
 * How many runs failed, from the failed attempts and the retries over the same period: each retry follows exactly
 * one failed attempt of its run, so the failed attempts no retry followed are the runs that ended failed.
 *
 * @param failedAttempts The attempts that failed.
 * @param retries The retries that ran or are running.
 */
export function failedRunsOf(failedAttempts: number, retries: number): number {
	return Math.max(0, failedAttempts - retries);
}
