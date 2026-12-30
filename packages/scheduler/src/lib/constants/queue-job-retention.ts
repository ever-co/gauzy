import { DefaultJobOptions, KeepJobs } from 'bullmq';

const DAY_IN_SECONDS = 24 * 60 * 60;

/**
 * How many finished jobs one finishing job may remove.
 *
 * BullMQ removes old jobs inside the script that finishes a job, and Redis serves nobody else while a script runs. A
 * queue that never removed anything holds hundreds of thousands of them, so the bound is what makes the first removals
 * harmless: the old jobs go a few hundred at a time, on the queue's own ticks, instead of all at once.
 */
export const FINISHED_JOB_REMOVAL_LIMIT = 200;

/**
 * How long a finished job stays readable when neither its queue nor the job says otherwise.
 *
 * Without it BullMQ keeps every finished job for good. The schedules alone finish thousands of jobs a day, and the
 * queue store runs with `maxmemory-policy noeviction`: once it is full it refuses every write, and no job can be added.
 *
 * Both are bounded by age, never by `count`: BullMQ applies `limit` to an age only, so a `count` would remove a whole
 * backlog in one script.
 */
export const COMPLETED_JOB_RETENTION: Readonly<KeepJobs> = {
	age: 3 * DAY_IN_SECONDS,
	limit: FINISHED_JOB_REMOVAL_LIMIT
};

/** A failed job stays longer than a completed one: it is what somebody looks into. */
export const FAILED_JOB_RETENTION: Readonly<KeepJobs> = {
	age: 30 * DAY_IN_SECONDS,
	limit: FINISHED_JOB_REMOVAL_LIMIT
};

/**
 * The options every queue adds its jobs with. A job that sets `removeOnComplete` or `removeOnFail` is added with its own.
 *
 * BullMQ applies the setting of the job that finishes to every finished job of the queue, so the shortest retention in
 * use on a queue decides for all of them. A queue that must keep its jobs longer sets that in its own
 * `defaultJobOptions`, not on single jobs.
 */
export const DEFAULT_QUEUE_JOB_OPTIONS: Readonly<DefaultJobOptions> = {
	removeOnComplete: COMPLETED_JOB_RETENTION,
	removeOnFail: FAILED_JOB_RETENTION
};
