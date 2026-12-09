import { IAdminHeartbeatJob } from '@gauzy/contracts';
import { SchedulerJobDescriptor } from '@gauzy/scheduler';
import { IAdminDeclaredJob } from '../jobs/admin-jobs.types';

/** The prefix of an interval in the console's schedule notation, as an override states it too. */
const INTERVAL_PREFIX = 'every:';

/**
 * A job's declared schedule in the console's notation: its cron expression, `every:<ms>` for an interval, or none
 * for a job that runs only when asked or at start-up.
 */
export function scheduleOf(job: SchedulerJobDescriptor): string | null {
	if (job.cron) {
		return job.cron;
	}
	if (job.intervalMs !== undefined) {
		return `${INTERVAL_PREFIX}${job.intervalMs}`;
	}
	return null;
}

/**
 * What this process states about a job when its summary is refreshed: its name, as the ledger records it, and its
 * schedule. The owner plugin and the next run are left to what was stored before.
 */
export function toDeclaredJob(job: SchedulerJobDescriptor): IAdminDeclaredJob {
	return { jobId: job.id, jobName: job.id, schedule: scheduleOf(job) };
}

/** A job as this process's heartbeat reports it. */
export function toHeartbeatJob(job: SchedulerJobDescriptor): IAdminHeartbeatJob {
	return {
		jobId: job.id,
		jobName: job.id,
		schedule: scheduleOf(job),
		queueName: job.queueName ?? null,
		enabled: job.enabled,
		running: job.running
	};
}
