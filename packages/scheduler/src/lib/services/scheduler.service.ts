import { Injectable, NotFoundException } from '@nestjs/common';
import { SchedulerJobDescriptor, SchedulerJobScheduleType } from '../interfaces/scheduler-job-descriptor.interface';
import { SchedulerQueueJobInput } from '../interfaces/scheduler-queue-job.interface';
import { SchedulerJobGate } from '../interfaces/scheduler-job-gate.interface';
import { SchedulerRunOptions } from '../interfaces/scheduler-run-options.interface';
import { SchedulerRunRecorder } from '../interfaces/scheduler-run-recorder.interface';
import { SchedulerJobRegistryService } from './scheduler-job-registry.service';
import { SchedulerJobRunnerService } from './scheduler-job-runner.service';
import { SchedulerQueueService } from './scheduler-queue.service';

@Injectable()
export class SchedulerService {
	constructor(
		private readonly jobRegistry: SchedulerJobRegistryService,
		private readonly jobRunner: SchedulerJobRunnerService,
		private readonly queueService: SchedulerQueueService
	) {}

	/**
	 * Attaches the run ledger every run of every job passes through, or detaches it with `null`.
	 *
	 * This is the scheduler's whole integration surface for a ledger. The host process — the one that
	 * owns a database — injects this service, which the scheduler module exports, and hands in its
	 * recorder at boot; nothing else in this package changes, and a process that never calls this
	 * records nothing and behaves exactly as before. It lives here rather than on the runner because
	 * `SchedulerService` is the exported control surface and the runner is an implementation detail.
	 *
	 * @param recorder The ledger, or null to record nothing.
	 */
	attachRunRecorder(recorder: SchedulerRunRecorder | null): void {
		this.jobRunner.setRunRecorder(recorder);
	}

	/** Whether this process currently records its runs. */
	hasRunRecorder(): boolean {
		return this.jobRunner.hasRunRecorder();
	}

	/**
	 * Attaches the job control asked before every run whether the job is paused, or detaches it with `null`.
	 *
	 * The host process that keeps operators' pauses hands its gate in at boot, as it does a recorder. A process
	 * that never calls this runs every job exactly as before, and a gate that fails is logged and ignored for
	 * that run.
	 *
	 * @param gate The gate, or null to let every job run.
	 */
	attachJobGate(gate: SchedulerJobGate | null): void {
		this.jobRunner.setJobGate(gate);
	}

	/** Whether this process currently asks a gate before each run. */
	hasJobGate(): boolean {
		return this.jobRunner.hasJobGate();
	}

	/**
	 * Whether this process runs its scheduled jobs.
	 *
	 * Every process discovers and lists the jobs its providers declare, but only one whose scheduler root is
	 * registered enabled ticks them and runs them on `triggerNow`; elsewhere (the API, a worker started with its
	 * scheduler off) a run asked for is a no-op. A host that runs jobs on someone's behalf asks this first.
	 */
	isEnabled(): boolean {
		return this.jobRunner.isEnabled();
	}

	listJobs(): SchedulerJobDescriptor[] {
		return this.jobRegistry.getAll().map((job) => ({
			id: job.id,
			providerName: job.providerName,
			methodName: job.methodName,
			description: job.options.description,
			enabled: job.options.enabled,
			runOnStart: job.options.runOnStart,
			scheduleType: this.resolveScheduleType(job.options.cron, job.options.intervalMs),
			executionTarget: job.options.queueName ? 'queue' : 'inline',
			cron: job.options.cron,
			intervalMs: job.options.intervalMs,
			queueName: job.options.queueName,
			queueJobName: job.options.queueJobName,
			running: this.jobRunner.isRunning(job.id)
		}));
	}

	/**
	 * Runs a registered job now, in this process.
	 *
	 * @param jobId The registered job's id.
	 * @param run What caused the run and who asked for it, such as `{ trigger: 'MANUAL', requestedBy }` for an
	 * operator's "run now". Without it the run is recorded as it always was, as `SCHEDULED` with nobody named.
	 * @throws NotFoundException when no job of that id is registered in this process.
	 */
	async triggerNow(jobId: string, run?: SchedulerRunOptions): Promise<void> {
		const job = this.jobRegistry.getById(jobId);
		if (!job) {
			throw new NotFoundException(`Scheduled job "${jobId}" not found.`);
		}

		await this.jobRunner.execute(job, run);
	}

	async enqueue<TData = unknown>(input: SchedulerQueueJobInput<TData>): Promise<void> {
		await this.queueService.enqueue(input);
	}

	private resolveScheduleType(cron?: string, intervalMs?: number): SchedulerJobScheduleType {
		if (cron) {
			return 'cron';
		}
		if (intervalMs !== undefined) {
			return 'interval';
		}
		return 'manual';
	}
}
