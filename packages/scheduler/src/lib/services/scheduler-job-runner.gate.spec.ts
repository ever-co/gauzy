import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { DiscoveredScheduledJob, ResolvedScheduledJobOptions } from '../interfaces/discovered-scheduled-job.interface';
import { SchedulerJobGate, SchedulerJobTick } from '../interfaces/scheduler-job-gate.interface';
import {
	SchedulerRunOutcome,
	SchedulerRunRecorder,
	SchedulerRunSkip,
	SchedulerRunStart
} from '../interfaces/scheduler-run-recorder.interface';
import { ResolvedSchedulerModuleOptions } from '../interfaces/scheduler-module-options.interface';
import { JOB_GATE_DECISION_TIMEOUT_MS, SchedulerJobRunnerService } from './scheduler-job-runner.service';
import { SchedulerService } from './scheduler.service';

/**
 * The job gate seam: an operator's pause, asked before a run starts.
 *
 * The scheduler runs every job of every installation, so two properties come first. A process with no gate
 * attached runs every job exactly as before, with the same records; and a gate that throws or rejects never stops
 * a run, it is logged and the run goes on as if no gate were attached.
 */
describe('SchedulerJobRunnerService: the job gate seam', () => {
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

	/** The invoice reminders sweep, with a handler the case controls. */
	const invoiceReminders = (
		handler: () => Promise<unknown>,
		overrides: Partial<ResolvedScheduledJobOptions> = {}
	): DiscoveredScheduledJob => ({
		id: 'invoice-reminders.sweep',
		providerName: 'InvoiceReminderScheduler',
		methodName: 'sweep',
		options: jobOptions(overrides),
		handler
	});

	/** A ledger that keeps everything it is told. */
	const ledger = () => {
		const started: SchedulerRunStart[] = [];
		const finished: SchedulerRunOutcome[] = [];
		const skipped: SchedulerRunSkip[] = [];
		const port: SchedulerRunRecorder = {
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

		return { port, started, finished, skipped };
	};

	/** A gate whose pause the case switches, and which keeps every question it was asked. */
	const switchableGate = (paused: boolean) => {
		const asked: SchedulerJobTick[] = [];
		const state = { paused };
		const gate: SchedulerJobGate = {
			beforeRun: async (tick) => {
				asked.push(tick);
				return { paused: state.paused };
			}
		};

		return { gate, asked, state };
	};

	/** Lets every pending continuation run, so a run in flight reaches its handler. */
	const settle = () =>
		new Promise<void>((resolve) => {
			setImmediate(resolve);
		});

	/** A run the case releases when it chooses. */
	const heldRun = () => {
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});

		return { held, release: () => release() };
	};

	let loggedErrors: jest.SpyInstance;

	beforeEach(() => {
		loggedErrors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => {
		loggedErrors.mockRestore();
	});

	it('runs the job and records exactly what it recorded before when no gate is attached', async () => {
		const runs: number[] = [];
		const recorded = ledger();
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		runner.setRunRecorder(recorded.port);
		await runner.execute(invoiceReminders(async () => runs.push(1)));

		expect(runner.hasJobGate()).toBe(false);
		expect(runs).toHaveLength(1);
		expect(recorded.started).toEqual([
			{
				jobId: 'invoice-reminders.sweep',
				jobName: 'invoice-reminders.sweep',
				trigger: 'SCHEDULED',
				attemptCount: 1,
				nodeId: expect.any(String),
				startedAt: expect.any(Date)
			}
		]);
		expect(recorded.finished).toEqual([
			{ status: 'SUCCEEDED', finishedAt: expect.any(Date), durationMs: expect.any(Number), attemptCount: 1 }
		]);
		expect(recorded.skipped).toHaveLength(0);
	});

	it('marks a run as running in the same turn it is asked for when no gate is attached', async () => {
		const recorded = ledger();
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);
		const inFlight = heldRun();

		runner.setRunRecorder(recorded.port);

		// Without a gate nothing is awaited ahead of the overlap check, so the job is running as soon as the tick
		// is asked for, exactly as before the gate existed.
		const first = runner.execute(invoiceReminders(async () => inFlight.held));
		expect(runner.isRunning('invoice-reminders.sweep')).toBe(true);
		await runner.execute(invoiceReminders(async () => undefined));
		inFlight.release();
		await first;

		expect(recorded.started).toHaveLength(1);
		expect(recorded.skipped).toHaveLength(1);
		expect(recorded.skipped[0]).toMatchObject({ cause: 'OVERLAP', trigger: 'SCHEDULED', attemptCount: 1 });
		expect(recorded.skipped[0].reason).toContain('still in progress');
	});

	it('does not start a paused job and records the tick as skipped with the reason "paused"', async () => {
		const runs: number[] = [];
		const recorded = ledger();
		const control = switchableGate(true);
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		runner.setRunRecorder(recorded.port);
		runner.setJobGate(control.gate);
		await runner.execute(invoiceReminders(async () => runs.push(1)));

		expect(runs).toHaveLength(0);
		expect(recorded.started).toHaveLength(0);
		expect(recorded.skipped).toEqual([
			{
				jobId: 'invoice-reminders.sweep',
				jobName: 'invoice-reminders.sweep',
				trigger: 'SCHEDULED',
				attemptCount: 1,
				reason: 'paused',
				cause: 'PAUSED',
				observedAt: expect.any(Date)
			}
		]);
	});

	it('skips a paused job quietly in a process that records nothing', async () => {
		const runs: number[] = [];
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		runner.setJobGate(switchableGate(true).gate);

		await expect(runner.execute(invoiceReminders(async () => runs.push(1)))).resolves.toBeUndefined();
		expect(runs).toHaveLength(0);
	});

	it('runs the job when the gate answers that it is not paused', async () => {
		const runs: number[] = [];
		const recorded = ledger();
		const control = switchableGate(false);
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		runner.setRunRecorder(recorded.port);
		runner.setJobGate(control.gate);
		await runner.execute(invoiceReminders(async () => runs.push(1)));

		expect(runs).toHaveLength(1);
		expect(control.asked).toEqual([{ jobId: 'invoice-reminders.sweep', trigger: 'SCHEDULED' }]);
		expect(recorded.finished.map((outcome) => outcome.status)).toEqual(['SUCCEEDED']);
	});

	it('tells the gate what caused a manual run and who asked, and leaves the decision to it', async () => {
		const runs: string[] = [];
		const recorded = ledger();
		const asked: SchedulerJobTick[] = [];
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		// A control that pauses the job's own ticks and still lets an operator run it by hand.
		runner.setJobGate({
			beforeRun: async (tick) => {
				asked.push(tick);
				return { paused: tick.trigger === 'SCHEDULED' };
			}
		});
		runner.setRunRecorder(recorded.port);

		await runner.execute(invoiceReminders(async () => runs.push('tick')));
		await runner.execute(
			invoiceReminders(async () => runs.push('manual')),
			{
				trigger: 'MANUAL',
				requestedBy: 'marie@example.com'
			}
		);

		expect(runs).toEqual(['manual']);
		expect(asked).toEqual([
			{ jobId: 'invoice-reminders.sweep', trigger: 'SCHEDULED' },
			{ jobId: 'invoice-reminders.sweep', trigger: 'MANUAL', requestedBy: 'marie@example.com' }
		]);
		expect(recorded.skipped.map((skip) => skip.cause)).toEqual(['PAUSED']);
		expect(recorded.started[0]).toMatchObject({ trigger: 'MANUAL', requestedBy: 'marie@example.com' });
	});

	it('records a tick fired while a paused job is still running as paused, and lets that run finish', async () => {
		const recorded = ledger();
		const control = switchableGate(false);
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);
		const inFlight = heldRun();

		runner.setRunRecorder(recorded.port);
		runner.setJobGate(control.gate);

		const first = runner.execute(invoiceReminders(async () => inFlight.held));
		await settle();
		control.state.paused = true;
		await runner.execute(invoiceReminders(async () => undefined));
		inFlight.release();
		await first;

		expect(recorded.skipped).toHaveLength(1);
		expect(recorded.skipped[0]).toMatchObject({ cause: 'PAUSED', reason: 'paused' });
		expect(recorded.finished.map((outcome) => outcome.status)).toEqual(['SUCCEEDED']);
	});

	it('does not ask the gate again for a retry, so a pause never cuts a started run short', async () => {
		let calls = 0;
		const recorded = ledger();
		const control = switchableGate(false);
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		runner.setRunRecorder(recorded.port);
		runner.setJobGate(control.gate);
		await runner.execute(
			invoiceReminders(
				async () => {
					calls += 1;
					control.state.paused = true;
					if (calls === 1) {
						throw new Error('the first attempt threw');
					}
				},
				{ retries: 1 }
			)
		);

		expect(calls).toBe(2);
		expect(control.asked).toHaveLength(1);
		expect(recorded.finished.map((outcome) => outcome.status)).toEqual(['FAILED', 'SUCCEEDED']);
		expect(recorded.skipped).toHaveLength(0);
	});

	const failingGates: Array<[string, SchedulerJobGate]> = [
		[
			'throws',
			{
				beforeRun: () => {
					throw new Error('the control store is unreachable');
				}
			}
		],
		[
			'rejects',
			{
				beforeRun: async () => {
					throw new Error('the control store is unreachable');
				}
			}
		],
		['answers nothing', { beforeRun: async () => undefined as never }]
	];

	it.each(failingGates)('runs the job as if no gate were attached when the gate %s', async (_label, gate) => {
		const runs: number[] = [];
		const recorded = ledger();
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		runner.setRunRecorder(recorded.port);
		runner.setJobGate(gate);

		await expect(runner.execute(invoiceReminders(async () => runs.push(1)))).resolves.toBeUndefined();

		expect(runs).toHaveLength(1);
		expect(recorded.started).toHaveLength(1);
		expect(recorded.started[0].trigger).toBe('SCHEDULED');
		expect(recorded.finished.map((outcome) => outcome.status)).toEqual(['SUCCEEDED']);
		expect(recorded.skipped).toHaveLength(0);
		expect(loggedErrors).toHaveBeenCalledWith(
			expect.stringContaining('as if no gate were attached'),
			expect.any(String)
		);
	});

	describe('the deadline on the gate', () => {
		beforeEach(() => {
			jest.useFakeTimers();
		});

		afterEach(() => {
			jest.useRealTimers();
		});

		it('runs the job as if no gate were attached when the gate never answers', async () => {
			const runs: number[] = [];
			const recorded = ledger();
			const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

			runner.setRunRecorder(recorded.port);
			runner.setJobGate({ beforeRun: () => new Promise(() => undefined) });

			const run = runner.execute(invoiceReminders(async () => runs.push(1)));
			await jest.advanceTimersByTimeAsync(JOB_GATE_DECISION_TIMEOUT_MS - 1);

			expect(runs).toHaveLength(0);

			await jest.advanceTimersByTimeAsync(1);
			await run;

			expect(runs).toHaveLength(1);
			expect(recorded.finished.map((outcome) => outcome.status)).toEqual(['SUCCEEDED']);
			expect(recorded.skipped).toHaveLength(0);
			expect(loggedErrors).toHaveBeenCalledWith(
				expect.stringContaining('as if no gate were attached'),
				expect.stringContaining('did not answer')
			);
			expect(jest.getTimerCount()).toBe(0);
		});

		it('still lets a gate that answers just before the deadline decide', async () => {
			const runs: number[] = [];
			const recorded = ledger();
			const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

			runner.setRunRecorder(recorded.port);
			runner.setJobGate({
				beforeRun: () =>
					new Promise((resolve) => {
						setTimeout(() => resolve({ paused: true }), JOB_GATE_DECISION_TIMEOUT_MS - 1);
					})
			});

			const run = runner.execute(invoiceReminders(async () => runs.push(1)));
			await jest.advanceTimersByTimeAsync(JOB_GATE_DECISION_TIMEOUT_MS - 1);
			await run;

			expect(runs).toHaveLength(0);
			expect(recorded.skipped.map((skip) => skip.cause)).toEqual(['PAUSED']);
			expect(loggedErrors).not.toHaveBeenCalled();
			// The deadline's own timer is cleared once the gate has answered.
			expect(jest.getTimerCount()).toBe(0);
		});
	});

	it("keeps a failing gate from replacing the job's own error", async () => {
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		runner.setJobGate(failingGates[1][1]);

		await expect(
			runner.execute(
				invoiceReminders(async () => {
					throw new Error('the sweep itself failed');
				})
			)
		).rejects.toThrow('the sweep itself failed');
	});

	it('detaches the gate with null, so a process can stop pausing without restarting', async () => {
		const runs: number[] = [];
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);

		runner.setJobGate(switchableGate(true).gate);
		runner.setJobGate(null);
		await runner.execute(invoiceReminders(async () => runs.push(1)));

		expect(runner.hasJobGate()).toBe(false);
		expect(runs).toHaveLength(1);
	});

	it('is reachable through the service the scheduler module exports, which is the wiring point', () => {
		const runner = new SchedulerJobRunnerService(moduleOptions, queueService);
		const service = new SchedulerService({ getAll: () => [] } as never, runner, queueService);

		service.attachJobGate(switchableGate(true).gate);

		expect(service.hasJobGate()).toBe(true);
		expect(runner.hasJobGate()).toBe(true);

		service.attachJobGate(null);

		expect(service.hasJobGate()).toBe(false);
		expect(runner.hasJobGate()).toBe(false);
	});
});
