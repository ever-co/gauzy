import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { DiscoveredScheduledJob, ResolvedScheduledJobOptions } from '../interfaces/discovered-scheduled-job.interface';
import { SchedulerRunHandle, SchedulerRunRecorder } from '../interfaces/scheduler-run-recorder.interface';
import { ResolvedSchedulerModuleOptions } from '../interfaces/scheduler-module-options.interface';
import { SchedulerJobRunnerService } from './scheduler-job-runner.service';
import { SchedulerService } from './scheduler.service';

/**
 * A caller of `triggerNow` learns which run is its own: told once, when its run starts, with the ledger row of the
 * run's first attempt; never told for a run that did not start.
 */
describe('SchedulerService.triggerNow: telling the caller its run started', () => {
	const moduleOptions = {
		enabled: true,
		enableQueueing: false,
		defaultQueueName: 'default-queue',
		logRegisteredJobs: false,
		defaultJobOptions: { enabled: true, preventOverlap: true, retries: 0, retryDelayMs: 0, maxRandomDelayMs: 0 }
	} as ResolvedSchedulerModuleOptions;

	const queueService = { enqueue: async () => undefined } as never;

	const outboxDispatch = (
		handler: () => Promise<unknown>,
		overrides: Partial<ResolvedScheduledJobOptions> = {}
	): DiscoveredScheduledJob => ({
		id: 'event-outbox.dispatch',
		providerName: 'EventOutboxDispatchScheduler',
		methodName: 'dispatch',
		options: {
			enabled: true,
			runOnStart: false,
			preventOverlap: true,
			retries: 0,
			retryDelayMs: 0,
			maxRandomDelayMs: 0,
			...overrides
		},
		handler
	});

	/** A service over one job, recording into a ledger that answers each opened attempt with its own row. */
	const serviceFor = (job: DiscoveredScheduledJob, recorder: SchedulerRunRecorder | null = null) => {
		let opened = 0;
		const ledger: SchedulerRunRecorder = recorder ?? {
			beginRun: async () => {
				opened += 1;
				return { id: `run-${opened}` };
			},
			finishRun: async () => undefined,
			recordSkippedOverlap: async () => undefined
		};
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);
		const service = new SchedulerService({ getById: () => job } as never, runner, queueService);
		service.attachRunRecorder(ledger);
		return { service };
	};

	beforeEach(() => {
		for (const level of ['error', 'warn', 'debug'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
		}
	});

	afterEach(() => jest.restoreAllMocks());

	it("tells the caller its run started, with the first attempt's ledger row, before the job runs", async () => {
		const order: string[] = [];
		const job = outboxDispatch(async () => {
			order.push('job');
		});
		const { service } = serviceFor(job);
		const told: Array<SchedulerRunHandle | null> = [];

		await service.triggerNow(job.id, {
			trigger: 'MANUAL',
			onStart: (firstAttempt) => {
				told.push(firstAttempt);
				order.push('told');
			}
		});

		expect(told).toEqual([{ id: 'run-1' }]);
		expect(order).toEqual(['told', 'job']);
	});

	it('tells it once for a run that retries, with the first attempt, and still when the run fails', async () => {
		const job = outboxDispatch(
			async () => {
				throw new Error('the provider refused');
			},
			{ retries: 1 }
		);
		const { service } = serviceFor(job);
		const told: Array<SchedulerRunHandle | null> = [];

		await expect(
			service.triggerNow(job.id, { trigger: 'MANUAL', onStart: (firstAttempt) => told.push(firstAttempt) })
		).rejects.toThrow('the provider refused');

		expect(told).toEqual([{ id: 'run-1' }]);
	});

	it('tells it null when no ledger recorded the run', async () => {
		const job = outboxDispatch(async () => undefined);
		const { service } = serviceFor(job);
		service.attachRunRecorder(null);
		const told: Array<SchedulerRunHandle | null> = [];

		await service.triggerNow(job.id, { trigger: 'MANUAL', onStart: (firstAttempt) => told.push(firstAttempt) });

		expect(told).toEqual([null]);
	});

	it('never tells it for a run another run held, in this process or in the ledger, nor for a paused one', async () => {
		let release: () => void = () => undefined;
		const job = outboxDispatch(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				})
		);
		const { service } = serviceFor(job);
		const told: Array<SchedulerRunHandle | null> = [];
		const onStart = (firstAttempt: SchedulerRunHandle | null) => told.push(firstAttempt);

		const first = service.triggerNow(job.id, { trigger: 'MANUAL' });
		await new Promise((resolve) => setImmediate(resolve));
		await service.triggerNow(job.id, { trigger: 'MANUAL', onStart });
		release();
		await first;

		const heldByTheLedger = serviceFor(job, {
			beginRun: async () => null,
			finishRun: async () => undefined,
			recordSkippedOverlap: async () => undefined
		});
		await heldByTheLedger.service.triggerNow(job.id, { trigger: 'MANUAL', onStart });

		const paused = serviceFor(outboxDispatch(async () => undefined));
		paused.service.attachJobGate({ beforeRun: async () => ({ paused: true }) });
		await paused.service.triggerNow(job.id, { trigger: 'SCHEDULED', onStart });

		expect(told).toEqual([]);
	});

	it('runs the job when the listener throws', async () => {
		const handler = jest.fn(async () => undefined);
		const job = outboxDispatch(handler);
		const { service } = serviceFor(job);

		await service.triggerNow(job.id, {
			trigger: 'MANUAL',
			onStart: () => {
				throw new Error('the caller is gone');
			}
		});

		expect(handler).toHaveBeenCalledTimes(1);
	});

	it('logs an async listener that rejects, as one that throws, and runs the job', async () => {
		const handler = jest.fn(async () => undefined);
		const job = outboxDispatch(handler);
		const { service } = serviceFor(job);

		await service.triggerNow(job.id, {
			trigger: 'MANUAL',
			onStart: async () => {
				throw new Error('the caller is gone');
			}
		});
		await new Promise((resolve) => setImmediate(resolve));

		expect(handler).toHaveBeenCalledTimes(1);
		expect(Logger.prototype.error).toHaveBeenCalledWith(
			expect.stringContaining('could not be told that its run started'),
			expect.stringContaining('the caller is gone')
		);
	});

	it('logs a listener whose answer is a thenable that rejects, not only a native promise', async () => {
		const handler = jest.fn(async () => undefined);
		const job = outboxDispatch(handler);
		const { service } = serviceFor(job);
		const rejectingThenable = {
			then: (_resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
				reject(new Error('the caller is gone'))
		};

		await service.triggerNow(job.id, {
			trigger: 'MANUAL',
			onStart: () => rejectingThenable as never
		});
		await new Promise((resolve) => setImmediate(resolve));

		expect(handler).toHaveBeenCalledTimes(1);
		expect(Logger.prototype.error).toHaveBeenCalledWith(
			expect.stringContaining('could not be told that its run started'),
			expect.stringContaining('the caller is gone')
		);
	});
});
