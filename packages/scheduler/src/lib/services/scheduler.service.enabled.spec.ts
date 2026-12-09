import 'reflect-metadata';
import { DiscoveredScheduledJob } from '../interfaces/discovered-scheduled-job.interface';
import { SchedulerRunStart } from '../interfaces/scheduler-run-recorder.interface';
import { ResolvedSchedulerModuleOptions } from '../interfaces/scheduler-module-options.interface';
import { SchedulerJobRunnerService } from './scheduler-job-runner.service';
import { SchedulerService } from './scheduler.service';

/**
 * Whether this process runs its jobs, as a host that runs jobs on someone's behalf asks it: every process lists the
 * jobs its providers declare, and only one whose scheduler root is enabled runs them.
 */
describe('SchedulerService.isEnabled', () => {
	const optionsWith = (enabled: boolean) =>
		({
			enabled,
			enableQueueing: false,
			defaultQueueName: 'default-queue',
			logRegisteredJobs: false,
			defaultJobOptions: { enabled: true, preventOverlap: true, retries: 0, retryDelayMs: 0, maxRandomDelayMs: 0 }
		}) as ResolvedSchedulerModuleOptions;

	const queueService = { enqueue: async () => undefined } as never;

	const outboxDispatch: DiscoveredScheduledJob = {
		id: 'event-outbox.dispatch',
		providerName: 'EventOutboxDispatchScheduler',
		methodName: 'dispatch',
		options: {
			enabled: true,
			runOnStart: false,
			preventOverlap: true,
			retries: 0,
			retryDelayMs: 0,
			maxRandomDelayMs: 0
		},
		handler: async () => undefined
	};

	const serviceWith = (enabled: boolean) => {
		const started: SchedulerRunStart[] = [];
		const registry = { getById: () => outboxDispatch, getAll: () => [outboxDispatch] };
		const runner = new SchedulerJobRunnerService(optionsWith(enabled), queueService);
		const service = new SchedulerService(registry as never, runner, queueService);
		service.attachRunRecorder({
			beginRun: async (run) => {
				started.push(run);
				return { id: 'run-1' };
			},
			finishRun: async () => undefined,
			recordSkippedOverlap: async () => undefined
		});
		return { service, started };
	};

	it('says so where the scheduler root is enabled, and the job runs when asked', async () => {
		const { service, started } = serviceWith(true);

		await service.triggerNow(outboxDispatch.id, { trigger: 'MANUAL' });

		expect(service.isEnabled()).toBe(true);
		expect(started).toHaveLength(1);
	});

	it('says not where the root is disabled, while the job is still listed and a run asked for is a no-op', async () => {
		const { service, started } = serviceWith(false);

		await service.triggerNow(outboxDispatch.id, { trigger: 'MANUAL' });

		expect(service.isEnabled()).toBe(false);
		expect(service.listJobs().map((job) => job.id)).toEqual([outboxDispatch.id]);
		expect(started).toEqual([]);
	});
});
