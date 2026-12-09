import { Inject, Injectable, Logger } from '@nestjs/common';
import { JobsOptions } from 'bullmq';
import { SCHEDULER_MODULE_OPTIONS } from '../constants/scheduler.constants';
import { DiscoveredScheduledJob } from '../interfaces/discovered-scheduled-job.interface';
import { SchedulerJobGate } from '../interfaces/scheduler-job-gate.interface';
import {
	SchedulerRunHandle,
	SchedulerRunRecorder,
	SchedulerRunSkipCause,
	SchedulerRunStatus,
	SchedulerRunTrigger
} from '../interfaces/scheduler-run-recorder.interface';
import { ResolvedSchedulerModuleOptions } from '../interfaces/scheduler-module-options.interface';
import { SchedulerRunOptions, SchedulerRunStartTrigger } from '../interfaces/scheduler-run-options.interface';
import { schedulerNodeId } from '../utils/scheduler-node-id';
import { SchedulerQueueService } from './scheduler-queue.service';

/** The reason a paused job's skipped tick is recorded with, as operators read it in the ledger. */
const PAUSED_REASON = 'paused';

/**
 * How long a run waits for the job gate's answer before it goes on as if no gate were attached. Long enough for a
 * control store read, short enough that a read that hangs cannot hold a tick, or the start-up pass that runs its
 * jobs one after another, for long.
 */
export const JOB_GATE_DECISION_TIMEOUT_MS = 5000;

/** What opening an attempt answered. */
type BeginRunResult =
	| { outcome: 'recorded'; handle: SchedulerRunHandle }
	| { outcome: 'refused' }
	| { outcome: 'unavailable' };

/**
 * Runs a discovered job, and — when a run recorder is attached — writes down what it ran.
 *
 * **This is the scheduler's single funnel.** Every entry point reaches a job through `execute()`: a
 * cron tick, an interval tick, the start-up pass and a manual trigger all arrive here, so one hook
 * here observes every run rather than one per entry point.
 *
 * **The recorder is optional, and the scheduler behaves identically without one.** With no recorder
 * attached this class does exactly what it has always done: the handler runs, retries are attempted,
 * a failure is logged and rethrown. Nothing about a run's behaviour depends on whether somebody is
 * recording it, because every call through the port is caught here and only logged — a ledger that is
 * unreachable, slow or wrong must never turn a successful pass into a failed one, nor replace a job's
 * own error with its own.
 */
@Injectable()
export class SchedulerJobRunnerService {
	private readonly logger = new Logger(SchedulerJobRunnerService.name);
	private readonly runningJobs = new Set<string>();

	/** The attached ledger, or null when this process records nothing. */
	private runRecorder: SchedulerRunRecorder | null = null;

	/** The attached job control, or null when nothing can pause a job in this process. */
	private jobGate: SchedulerJobGate | null = null;

	constructor(
		@Inject(SCHEDULER_MODULE_OPTIONS)
		private readonly moduleOptions: ResolvedSchedulerModuleOptions,
		private readonly queueService: SchedulerQueueService
	) {}

	/**
	 * Attaches the ledger every run is written to, or detaches it with `null`.
	 *
	 * Set at boot by the process that owns the ledger: the scheduler cannot resolve one itself, because
	 * the ledger is a platform service in a package this one does not depend on. Attaching late is
	 * safe — a run that happened before the recorder existed is simply a run nobody recorded.
	 *
	 * @param recorder The recorder, or null to record nothing.
	 */
	setRunRecorder(recorder: SchedulerRunRecorder | null): void {
		this.runRecorder = recorder;
	}

	/** Whether this process currently records its runs. */
	hasRunRecorder(): boolean {
		return this.runRecorder !== null;
	}

	/**
	 * Attaches the control asked before each run whether the job is paused, or detaches it with `null`.
	 *
	 * Set at boot by the process that keeps operators' job controls, for the same reason as the recorder: the
	 * scheduler depends on no package that stores them.
	 *
	 * @param gate The gate, or null to let every job run.
	 */
	setJobGate(gate: SchedulerJobGate | null): void {
		this.jobGate = gate;
	}

	/** Whether this process currently asks a gate before each run. */
	hasJobGate(): boolean {
		return this.jobGate !== null;
	}

	/** Whether this process runs its jobs: false where the scheduler root is registered disabled. */
	isEnabled(): boolean {
		return this.moduleOptions.enabled;
	}

	isRunning(jobId: string): boolean {
		return this.runningJobs.has(jobId);
	}

	/**
	 * Runs a job once, with its retries.
	 *
	 * @param job The job to run.
	 * @param run What a caller that starts the run itself states about it; a tick of the job's schedule states nothing.
	 */
	async execute(job: DiscoveredScheduledJob, run: SchedulerRunOptions = {}): Promise<void> {
		if (!this.moduleOptions.enabled || !job.options.enabled) {
			return;
		}

		// Asked before the overlap check, so a tick fired while a paused job's last run is still in flight is
		// recorded as paused rather than as an overlap. Without a gate nothing is awaited here, so the overlap
		// check sees the tick exactly when it always did.
		const gate = this.jobGate;
		if (gate !== null) {
			const paused = await this.isPaused(gate, job, run);
			if (paused) {
				this.logger.debug(`Skipping "${job.id}" because it is paused.`);
				await this.recordSkip(job, 'PAUSED', PAUSED_REASON, run);
				return;
			}
		}

		if (job.options.preventOverlap && this.runningJobs.has(job.id)) {
			this.logger.warn(`Skipping "${job.id}" because the previous run is still in progress.`);
			// A skip is a fact and not an absence: the tick was due, it could not start, and an
			// operator reading the ledger has to be able to tell that from a pass that never fired.
			await this.recordSkip(
				job,
				'OVERLAP',
				'the previous run of this job is still in progress in this process',
				run
			);
			return;
		}

		const startedAt = Date.now();
		this.runningJobs.add(job.id);

		try {
			await this.executeWithRetry(job, run);
			this.logger.debug(`Finished "${job.id}" in ${Date.now() - startedAt}ms`);
		} catch (error) {
			const message = error instanceof Error ? error.stack ?? error.message : String(error);
			this.logger.error(`Scheduled job "${job.id}" failed.`, message);
			throw error;
		} finally {
			this.runningJobs.delete(job.id);
		}
	}

	/**
	 * Asks the gate whether the job is paused.
	 *
	 * A gate that throws, rejects, answers nothing usable or does not answer within
	 * {@link JOB_GATE_DECISION_TIMEOUT_MS} is logged and read as "not paused", the rule the ledger follows too: a
	 * control store that cannot be read must not stop every pass of the process.
	 *
	 * @param gate The attached gate.
	 * @param job The job about to run.
	 * @param run What the caller stated about the run.
	 * @returns True only when the gate answered in time that the job is paused.
	 */
	private async isPaused(
		gate: SchedulerJobGate,
		job: DiscoveredScheduledJob,
		run: SchedulerRunOptions
	): Promise<boolean> {
		const deadline = new AbortController();

		try {
			const decision = await Promise.race([
				gate.beforeRun({
					jobId: job.id,
					trigger: startTriggerOf(run),
					...requesterOf(run)
				}),
				rejectAfter(
					JOB_GATE_DECISION_TIMEOUT_MS,
					`The job gate did not answer within ${JOB_GATE_DECISION_TIMEOUT_MS}ms.`,
					deadline.signal
				)
			]);

			return decision.paused === true;
		} catch (error) {
			this.logger.error(
				`Job gate could not answer for "${job.id}"; the job runs as if no gate were attached.`,
				describeError(error)
			);

			return false;
		} finally {
			deadline.abort();
		}
	}

	/**
	 * Every attempt of one run, each bracketed by the ledger when one is attached.
	 *
	 * One attempt is one ledger row, so a run that retried twice leaves three rows that say which
	 * attempt each was — which is the difference between "this job failed" and "this job failed three
	 * times and then gave up". The failure of an attempt is recorded before the retry delay, so the
	 * ledger shows the run in flight during the wait rather than after it.
	 *
	 * @param job The job being run.
	 * @param run What the caller stated about the run.
	 */
	private async executeWithRetry(job: DiscoveredScheduledJob, run: SchedulerRunOptions): Promise<void> {
		const attempts = job.options.retries + 1;
		let attempt = 1;
		let lastError: unknown;

		while (attempt <= attempts) {
			const startedAt = new Date();
			const begin = await this.beginRun(job, attempt, startedAt, run);

			if (begin.outcome === 'refused') {
				// Another live run of this job holds it — another replica, or a row an interrupted
				// process left behind that the ledger has not reclaimed yet. The tick is over, and it
				// is over as a recorded skip rather than as a failure.
				await this.recordSkip(job, 'OVERLAP', `another live run of "${job.id}" holds it`, run, attempt);
				return;
			}

			const handle = begin.outcome === 'recorded' ? begin.handle : null;
			const isFirstAttempt = attempt === 1;
			if (isFirstAttempt) {
				this.announceStart(job, run, handle);
			}

			try {
				await this.executeSingleAttempt(job);
				await this.finishRun(job, handle, 'SUCCEEDED', undefined, attempt, startedAt);
				return;
			} catch (error) {
				lastError = error;
				await this.finishRun(job, handle, 'FAILED', error, attempt, startedAt);

				const hasNextAttempt = attempt < attempts;
				if (!hasNextAttempt) {
					break;
				}

				this.logger.warn(
					`"${job.id}" failed on attempt ${attempt}/${attempts}. Retrying in ${job.options.retryDelayMs}ms.`
				);
				await sleep(job.options.retryDelayMs);
				attempt += 1;
			}
		}

		throw lastError;
	}

	/**
	 * Tells the caller that started the run that it started, with its first attempt's ledger row. A listener that
	 * throws, or whose promise rejects, is logged and never stops the run.
	 *
	 * @param job The job about to run.
	 * @param run What the caller stated about the run.
	 * @param firstAttempt The row the ledger opened, or null when none recorded it.
	 */
	private announceStart(
		job: DiscoveredScheduledJob,
		run: SchedulerRunOptions,
		firstAttempt: SchedulerRunHandle | null
	): void {
		if (!run.onStart) {
			return;
		}
		try {
			// Typed as returning nothing, so any listener fits; an async one answers a promise all the same. Taken in
			// by `Promise.resolve`, so a thenable, or a promise of another realm, that rejects is logged too.
			const answer: unknown = run.onStart(firstAttempt);
			Promise.resolve(answer).catch((error) => this.logStartNotTold(job, error));
		} catch (error) {
			this.logStartNotTold(job, error);
		}
	}

	private logStartNotTold(job: DiscoveredScheduledJob, error: unknown): void {
		this.logger.error(`The caller of "${job.id}" could not be told that its run started.`, describeError(error));
	}

	private async executeSingleAttempt(job: DiscoveredScheduledJob): Promise<void> {
		const execution = this.executeJobHandler(job);
		if (job.options.timeoutMs === undefined) {
			await execution;
			return;
		}

		const ac = new AbortController();
		try {
			await Promise.race([execution, timeout(job.options.timeoutMs, job.id, ac.signal)]);
		} finally {
			ac.abort(); // Cancel the timeout timer if the job finished first
		}
	}

	private async executeJobHandler(job: DiscoveredScheduledJob): Promise<void> {
		const data = await Promise.resolve(job.handler());

		if (!job.options.queueName) {
			return;
		}

		await this.queueService.enqueue({
			queueName: job.options.queueName,
			jobName: job.options.queueJobName ?? job.id,
			data,
			options: queuedScheduleJobOptions(job)
		});
	}

	/**
	 * Opens an attempt in the ledger, when one is attached.
	 *
	 * The three answers are kept apart on purpose, because only one of them is about the job. `recorded`
	 * carries the handle a later close needs; `refused` means the ledger knows of a live run of this job
	 * and the tick must not start; `unavailable` means the ledger itself could not be written to, and
	 * the job runs anyway — unrecorded, which is exactly what a deployment without a ledger does.
	 * Collapsing the last two would let a broken ledger silently stop every pass in the process, and
	 * collapsing the first two would lose the skip an operator needs to see.
	 *
	 * @param job The job about to run.
	 * @param attempt Which attempt this is, 1-based.
	 * @param startedAt When the attempt began.
	 * @param run What the caller stated about the run.
	 * @returns The result of opening the attempt.
	 */
	private async beginRun(
		job: DiscoveredScheduledJob,
		attempt: number,
		startedAt: Date,
		run: SchedulerRunOptions
	): Promise<BeginRunResult> {
		if (!this.runRecorder) {
			return { outcome: 'unavailable' };
		}

		try {
			const handle = await this.runRecorder.beginRun({
				jobId: job.id,
				jobName: job.id,
				trigger: this.triggerOf(attempt, run),
				attemptCount: attempt,
				nodeId: schedulerNodeId(),
				startedAt,
				...requesterOf(run)
			});

			return handle ? { outcome: 'recorded', handle } : { outcome: 'refused' };
		} catch (error) {
			this.logger.error(
				`Run ledger could not open "${job.id}" attempt ${attempt}; the job runs unrecorded.`,
				error instanceof Error ? error.message : String(error)
			);

			return { outcome: 'unavailable' };
		}
	}

	/**
	 * Closes an attempt in the ledger, when one was opened.
	 *
	 * A close that fails is logged and swallowed for the same reason an open is: the ledger is an
	 * observer of the run, and an observer that cannot write must not change what it observes.
	 *
	 * @param job The job that ran.
	 * @param handle The handle `beginRun` answered with, or null when nothing was recorded.
	 * @param status How the attempt ended.
	 * @param error The failure, when there was one.
	 * @param attempt Which attempt this was.
	 * @param startedAt When the attempt began.
	 */
	private async finishRun(
		job: DiscoveredScheduledJob,
		handle: SchedulerRunHandle | null,
		status: Exclude<SchedulerRunStatus, 'RUNNING'>,
		error: unknown,
		attempt: number,
		startedAt: Date
	): Promise<void> {
		if (!this.runRecorder || !handle) {
			return;
		}

		const finishedAt = new Date();

		try {
			await this.runRecorder.finishRun(handle, {
				status,
				finishedAt,
				durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
				attemptCount: attempt,
				...(error !== undefined ? { lastError: describeError(error) } : {})
			});
		} catch (ledgerError) {
			this.logger.error(
				`Run ledger could not close "${job.id}" attempt ${attempt}; the outcome is in the log only.`,
				ledgerError instanceof Error ? ledgerError.message : String(ledgerError)
			);
		}
	}

	/**
	 * Records a tick that could not start.
	 *
	 * @param job The job whose tick was refused.
	 * @param cause Which kind of refusal it was.
	 * @param reason Why it was refused.
	 * @param run What the caller stated about the refused run.
	 * @param attempt Which attempt was refused.
	 */
	private async recordSkip(
		job: DiscoveredScheduledJob,
		cause: SchedulerRunSkipCause,
		reason: string,
		run: SchedulerRunOptions,
		attempt = 1
	): Promise<void> {
		if (!this.runRecorder) {
			return;
		}

		try {
			await this.runRecorder.recordSkippedOverlap({
				jobId: job.id,
				jobName: job.id,
				trigger: this.triggerOf(attempt, run),
				attemptCount: attempt,
				reason,
				observedAt: new Date(),
				cause,
				...requesterOf(run)
			});
		} catch (error) {
			this.logger.error(
				`Run ledger could not record the skipped tick of "${job.id}".`,
				error instanceof Error ? error.message : String(error)
			);
		}
	}

	/** The first attempt of a run is what caused the run; a later one is a retry. */
	private triggerOf(attempt: number, run: SchedulerRunOptions): SchedulerRunTrigger {
		if (attempt > 1) {
			return 'RETRY';
		}

		return startTriggerOf(run);
	}
}

/**
 * The options a queued schedule's tick is added with: the schedule's own, deduplicated by the schedule's id.
 *
 * A queued schedule's run is the enqueue alone, so `preventOverlap` never sees the job it added waiting or running
 * in another process. While the consumers are down, every tick added one more job, and they all ran once the
 * consumers came back. With BullMQ's deduplication in simple mode (an id and no `ttl`), a tick adds nothing while a
 * job of the same schedule is waiting, delayed, retrying or active, and the id is released when that job completes
 * or fails. A dropped tick loses nothing: a queued schedule's job carries only the time it was asked.
 *
 * No fixed `jobId`: BullMQ ignores an add whose id exists in any state, so a failed job kept by `removeOnFail`
 * would block every later tick. A schedule that sets its own `deduplication` keeps it.
 *
 * @param job The queued schedule.
 * @returns The options to add its job with.
 */
export function queuedScheduleJobOptions(job: DiscoveredScheduledJob): JobsOptions {
	const ownOptions = job.options.queueJobOptions ?? {};

	return {
		...ownOptions,
		deduplication: ownOptions.deduplication ?? { id: job.id }
	};
}

/** What caused a run: what the caller stated, or a tick of the job's own schedule when it stated nothing. */
function startTriggerOf(run: SchedulerRunOptions): SchedulerRunStartTrigger {
	return run.trigger ?? 'SCHEDULED';
}

/** Who asked for a run, as record fields: none for a run nobody asked for, so a tick keeps its former fields. */
function requesterOf(run: SchedulerRunOptions): Pick<SchedulerRunOptions, 'requestedBy'> {
	if (run.requestedBy === undefined) {
		return {};
	}

	return { requestedBy: run.requestedBy };
}

/** The failure as one bounded line of text. */
function describeError(error: unknown): string {
	if (error instanceof Error) {
		return error.stack ?? error.message;
	}

	return String(error);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

function timeout(ms: number, jobId: string, signal?: AbortSignal): Promise<never> {
	return rejectAfter(ms, `Scheduled job "${jobId}" timed out after ${ms}ms.`, signal);
}

function rejectAfter(ms: number, message: string, signal?: AbortSignal): Promise<never> {
	return new Promise((_, reject) => {
		const timer = setTimeout(() => {
			reject(new Error(message));
		}, ms);

		// If the signal is already aborted, clear immediately
		if (signal?.aborted) {
			clearTimeout(timer);
			return;
		}

		// Listen for abort to clear the timer
		signal?.addEventListener('abort', () => {
			clearTimeout(timer);
		}, { once: true });
	});
}
