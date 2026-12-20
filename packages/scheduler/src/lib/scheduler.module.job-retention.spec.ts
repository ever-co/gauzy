import 'reflect-metadata';
import { DynamicModule } from '@nestjs/common';
import { COMPLETED_JOB_RETENTION, FAILED_JOB_RETENTION } from './constants/queue-job-retention';
import { SchedulerModule } from './scheduler.module';
import { normalizeQueueRegistrations } from './utils/normalize-queue-registrations';

const DAY_IN_SECONDS = 24 * 60 * 60;

/** The options `BullModule.forRoot()` shares with every queue of the process. */
const sharedQueueOptionsOf = (module: DynamicModule): Record<string, unknown> => {
	const providers = (module.imports ?? []).flatMap((imported) => (imported as DynamicModule)?.providers ?? []);
	const shared = providers.find((provider) =>
		String((provider as { provide?: unknown }).provide ?? '').startsWith('BULLMQ_CONFIG')
	) as { useValue: Record<string, unknown> };

	return shared.useValue;
};

/**
 * BullMQ keeps a finished job for good unless it is told otherwise. The schedules added theirs without saying, so the
 * worker's heartbeat alone left 2,880 records a day on a Redis that runs with `maxmemory-policy noeviction`.
 */
describe('SchedulerModule.forRoot: how long finished jobs stay', () => {
	it('gives every queue of the process a retention for completed and for failed jobs', () => {
		const options = sharedQueueOptionsOf(SchedulerModule.forRoot({ enableQueueing: true }));

		expect(options['defaultJobOptions']).toEqual({
			removeOnComplete: COMPLETED_JOB_RETENTION,
			removeOnFail: FAILED_JOB_RETENTION
		});
	});

	/**
	 * BullMQ applies `limit` to a removal by age only. A `count` removes everything beyond it in one script: 5.6 s for a
	 * backlog of 413,000 jobs, in which Redis answers nobody.
	 */
	it.each([
		['completed', COMPLETED_JOB_RETENTION, 3],
		['failed', FAILED_JOB_RETENTION, 30]
	])('removes %s jobs by age, a bounded number at a time, and never by count', (_state, retention, days) => {
		expect(retention).toEqual({ age: days * DAY_IN_SECONDS, limit: 200 });
	});

	it('keeps the retention of a queue that sets other default options, and lets the queue set its own', () => {
		const [reports, archive] = normalizeQueueRegistrations([
			{ name: 'reports', defaultJobOptions: { attempts: 3 } },
			{ name: 'archive', defaultJobOptions: { removeOnComplete: false } }
		]);

		expect(reports.defaultJobOptions).toEqual({
			attempts: 3,
			removeOnComplete: COMPLETED_JOB_RETENTION,
			removeOnFail: FAILED_JOB_RETENTION
		});
		expect(archive.defaultJobOptions).toEqual({ removeOnComplete: false, removeOnFail: FAILED_JOB_RETENTION });
	});
});
