import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { DiscoveredScheduledJob, ResolvedScheduledJobOptions } from '../interfaces/discovered-scheduled-job.interface';
import {
	SchedulerRunOutcome,
	SchedulerRunRecorder,
	SchedulerRunSkip,
	SchedulerRunStart
} from '../interfaces/scheduler-run-recorder.interface';
import { ResolvedSchedulerModuleOptions } from '../interfaces/scheduler-module-options.interface';
import { SchedulerJobRunnerService } from './scheduler-job-runner.service';
import { SchedulerService } from './scheduler.service';

/**
 * A run a caller starts itself: `triggerNow` with what caused it and who asked.
 *
 * The options are additive. A caller that passes none gets the run it always got, recorded as `SCHEDULED` with no
 * requester, and a caller that states a manual run gets it recorded as manual, with its requester on every attempt.
 */
describe('SchedulerService.triggerNow: a run a caller starts', () => {
	const moduleOptions = {
		enabled: true,
		enableQueueing: false,
		defaultQueueName: 'default-queue',
		logRegisteredJobs: false,
		defaultJobOptions: { enabled: true, preventOverlap: true, retries: 0, retryDelayMs: 0, maxRandomDelayMs: 0 }
	} as ResolvedSchedulerModuleOptions;

	const jobOptions = (overrides: Partial<ResolvedScheduledJobOptions> = {}): ResolvedScheduledJobOptions => ({
		enabled: true,
		runOnStart: false,
		preventOverlap: true,
		retries: 0,
		retryDelayMs: 0,
		maxRandomDelayMs: 0,
		...overrides
	});

	const queueService = { enqueue: async () => undefined } as never;

	/** The outbox dispatch pass, with a handler the case controls. */
	const outboxDispatch = (
		handler: () => Promise<unknown>,
		overrides: Partial<ResolvedScheduledJobOptions> = {}
	): DiscoveredScheduledJob => ({
		id: 'event-outbox.dispatch',
		providerName: 'EventOutboxDispatchScheduler',
		methodName: 'dispatch',
		options: jobOptions(overrides),
		handler
	});

	/** A service over one registered job, with a ledger that keeps everything it is told. */
	const serviceFor = (job: DiscoveredScheduledJob) => {
		const started: SchedulerRunStart[] = [];
		const finished: SchedulerRunOutcome[] = [];
		const skipped: SchedulerRunSkip[] = [];
		const ledger: SchedulerRunRecorder = {
			beginRun: async (run) => {
				started.push(run);
				return { id: `run-${started.length}` };
			},
			finishRun: async (_handle, outcome) => {
				finished.push(outcome);
			},
			recordSkippedOverlap: async (skip) => {
				skipped.push(skip);
			}
		};
		const registered = new Map([[job.id, job]]);
		const registry = { getById: (id: string) => registered.get(id) };
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);
		const service = new SchedulerService(registry as never, runner, queueService);

		service.attachRunRecorder(ledger);

		return { service, started, finished, skipped };
	};

	it('records a run started without options exactly as before: scheduled, with nobody named', async () => {
		const runs: number[] = [];
		const { service, started, finished } = serviceFor(outboxDispatch(async () => runs.push(1)));

		await service.triggerNow('event-outbox.dispatch');

		expect(runs).toHaveLength(1);
		expect(started).toEqual([
			{
				jobId: 'event-outbox.dispatch',
				jobName: 'event-outbox.dispatch',
				trigger: 'SCHEDULED',
				attemptCount: 1,
				nodeId: expect.any(String),
				startedAt: expect.any(Date)
			}
		]);
		expect(finished.map((outcome) => outcome.status)).toEqual(['SUCCEEDED']);
	});

	it('records a manual run with its trigger and who asked for it', async () => {
		const { service, started } = serviceFor(outboxDispatch(async () => undefined));

		await service.triggerNow('event-outbox.dispatch', { trigger: 'MANUAL', requestedBy: 'marie@example.com' });

		expect(started).toHaveLength(1);
		expect(started[0]).toMatchObject({ trigger: 'MANUAL', requestedBy: 'marie@example.com', attemptCount: 1 });
	});

	it('records the retry of a manual run as a retry, still naming who asked', async () => {
		let calls = 0;
		const { service, started } = serviceFor(
			outboxDispatch(
				async () => {
					calls += 1;
					if (calls === 1) {
						throw new Error('the first attempt threw');
					}
				},
				{ retries: 1 }
			)
		);

		await service.triggerNow('event-outbox.dispatch', { trigger: 'MANUAL', requestedBy: 'marie@example.com' });

		expect(started.map((run) => run.trigger)).toEqual(['MANUAL', 'RETRY']);
		expect(started.map((run) => run.requestedBy)).toEqual(['marie@example.com', 'marie@example.com']);
	});

	it('records a manual run refused by a run in flight as a skip with its trigger and requester', async () => {
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const { service, skipped } = serviceFor(outboxDispatch(async () => held));

		const first = service.triggerNow('event-outbox.dispatch');
		await Promise.resolve();
		await service.triggerNow('event-outbox.dispatch', { trigger: 'MANUAL', requestedBy: 'marie@example.com' });
		release();
		await first;

		expect(skipped).toHaveLength(1);
		expect(skipped[0]).toMatchObject({ trigger: 'MANUAL', requestedBy: 'marie@example.com' });
		expect(skipped[0].reason).toContain('still in progress');
	});

	it('still refuses a job that is not registered', async () => {
		const { service } = serviceFor(outboxDispatch(async () => undefined));

		await expect(service.triggerNow('invoice-reminders.sweep', { trigger: 'MANUAL' })).rejects.toBeInstanceOf(
			NotFoundException
		);
	});
});
