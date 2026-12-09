import { IJobExecution, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { SchedulerRunRecorder, SchedulerService } from '@gauzy/scheduler';
import {
	DiscoveredScheduledJob,
	ResolvedScheduledJobOptions
} from '@gauzy/scheduler/src/lib/interfaces/discovered-scheduled-job.interface';
import { ResolvedSchedulerModuleOptions } from '@gauzy/scheduler/src/lib/interfaces/scheduler-module-options.interface';
import { SchedulerJobRunnerService } from '@gauzy/scheduler/src/lib/services/scheduler-job-runner.service';
import { InMemoryTypeOrmRepository } from './in-memory-typeorm.repository';

/** `JobExecutionService.MAX_ERROR_LENGTH`, which this harness stands in for (`@gauzy/core` is mocked where it runs). */
const MAX_ERROR_LENGTH = 8_192;

/** A job as the scheduler's discovery registers it, with a handler the case controls. */
export function scheduledJob(
	id: string,
	handler: () => Promise<unknown> = async () => undefined,
	overrides: Partial<ResolvedScheduledJobOptions> = {}
): DiscoveredScheduledJob {
	return {
		id,
		providerName: 'AcmeScheduler',
		methodName: 'run',
		options: {
			enabled: true,
			runOnStart: false,
			preventOverlap: true,
			retries: 0,
			retryDelayMs: 0,
			maxRandomDelayMs: 0,
			cron: '0 * * * * *',
			...overrides
		},
		handler
	};
}

/** How old a live run is when the ledger closes it as interrupted: `JobExecutionService.STALE_RUN_TTL_MS`. */
const STALE_RUN_MS = 60_000;

/** Closes the job's live runs older than the ledger's staleness window, as the ledger does before it opens a run. */
function reclaimStaleRuns(ledger: InMemoryTypeOrmRepository<IJobExecution>, jobId: string, now: Date): void {
	for (const row of ledger.rows) {
		const startedAt = new Date(row.startedAt as Date);
		const isStale = now.getTime() - startedAt.getTime() > STALE_RUN_MS;
		if (row.jobId !== jobId || row.status !== JobExecutionStatus.RUNNING || !isStale) {
			continue;
		}
		Object.assign(row, {
			status: JobExecutionStatus.CANCELLED,
			finishedAt: now,
			durationMs: now.getTime() - startedAt.getTime(),
			lastError: `interrupted: no finish was recorded within ${STALE_RUN_MS}ms`
		});
	}
}

/**
 * The run ledger as the worker's ledger adapter writes it, over an in-memory table: one live run per job across the
 * installation (a second open is refused, as the ledger refuses it, once a live run older than the ledger's staleness
 * window is closed as interrupted), a closing write with the outcome's error and counters, and a skipped tick written
 * as a row with no node and no duration, `SKIPPED_PAUSED` for a paused job.
 */
export function ledgerRecorder(ledger: InMemoryTypeOrmRepository<IJobExecution>, nodeId: string): SchedulerRunRecorder {
	return {
		beginRun: async (run) => {
			const startedAt = run.startedAt;
			reclaimStaleRuns(ledger, run.jobId, startedAt);
			const live = ledger.rows.some(
				(row) => row.jobId === run.jobId && row.status === JobExecutionStatus.RUNNING
			);
			if (live) {
				return null;
			}
			const [opened] = ledger.seed({
				jobId: run.jobId,
				jobName: run.jobName,
				trigger: run.trigger as JobTrigger,
				status: JobExecutionStatus.RUNNING,
				attemptCount: run.attemptCount,
				startedAt,
				nodeId,
				tenantId: null
			});
			return { id: String(opened.id) };
		},
		finishRun: async (handle, outcome) => {
			// As `JobExecutionService.finishRun`: only a run still RUNNING is closed (one the reclaim already ended
			// keeps that outcome), and the failure text is cut to its `MAX_ERROR_LENGTH`.
			await ledger.update(
				{ id: handle.id, status: JobExecutionStatus.RUNNING },
				{
					status: outcome.status,
					finishedAt: outcome.finishedAt,
					durationMs: outcome.durationMs,
					attemptCount: outcome.attemptCount,
					...(outcome.lastError ? { lastError: outcome.lastError.slice(0, MAX_ERROR_LENGTH) } : {}),
					...(outcome.metadata ? { metadata: outcome.metadata } : {})
				}
			);
		},
		recordSkippedOverlap: async (skip) => {
			const observedAt = new Date();
			let status = JobExecutionStatus.SKIPPED_OVERLAP;
			if (skip.cause === 'PAUSED') {
				status = JobExecutionStatus.SKIPPED_PAUSED;
			}
			ledger.seed({
				jobId: skip.jobId,
				jobName: skip.jobName,
				trigger: skip.trigger as JobTrigger,
				status,
				attemptCount: skip.attemptCount,
				startedAt: observedAt,
				finishedAt: observedAt,
				durationMs: 0,
				lastError: skip.reason,
				metadata: { skipped: true, reason: skip.reason },
				nodeId: null,
				tenantId: null
			});
		}
	};
}

/**
 * One process's scheduler, the real service and runner over the jobs stated, recording into the ledger given.
 *
 * @param jobs The jobs its discovery registered.
 * @param ledger The installation's ledger table.
 * @param nodeId The name the process records its runs with.
 * @param enabled Whether its scheduler root is enabled, as in the worker.
 */
export function processScheduler(
	jobs: DiscoveredScheduledJob[],
	ledger: InMemoryTypeOrmRepository<IJobExecution>,
	nodeId: string,
	enabled = true
): SchedulerService {
	const moduleOptions = {
		enabled,
		enableQueueing: false,
		defaultQueueName: 'worker-default',
		logRegisteredJobs: false,
		defaultJobOptions: { enabled: true, preventOverlap: true, retries: 0, retryDelayMs: 0, maxRandomDelayMs: 0 }
	} as ResolvedSchedulerModuleOptions;
	const queueService = { enqueue: async () => undefined } as never;
	const registered = new Map(jobs.map((job) => [job.id, job]));
	const registry = { getAll: () => [...registered.values()], getById: (id: string) => registered.get(id) };
	const runner = new SchedulerJobRunnerService(moduleOptions, queueService);
	const scheduler = new SchedulerService(registry as never, runner, queueService);
	scheduler.attachRunRecorder(ledgerRecorder(ledger, nodeId));
	return scheduler;
}

/** The runner of a scheduler built by {@link processScheduler}, to tick a job as its timer does. */
export function runnerOf(scheduler: SchedulerService): SchedulerJobRunnerService {
	return Reflect.get(scheduler, 'jobRunner') as SchedulerJobRunnerService;
}
