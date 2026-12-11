import { Injectable } from '@nestjs/common';
import { SchedulerJobDescriptor, SchedulerService } from '@gauzy/scheduler';
import { AdminJobSummaryService } from '../jobs/admin-job-summary.service';
import { IAdminDeclaredJob } from '../jobs/admin-jobs.types';
import { messageOf } from './repeating-pass';
import { toDeclaredJob } from './scheduled-jobs';

/** What this process states about a job it registers; nothing for one it does not. */
function declaredFor(job: SchedulerJobDescriptor | undefined): IAdminDeclaredJob | undefined {
	if (!job) {
		return undefined;
	}
	return toDeclaredJob(job);
}

/**
 * Keeps the job summaries the jobs list reads (`admin_job_summary`) from the run ledger: a job's summary is rebuilt
 * once each of its runs in this process is over, and every summary is rebuilt hourly, from the jobs this process
 * registers and those summarized before.
 *
 * The job gate tells it which jobs start a run, as it is asked about each run; noting one is all a run waits for.
 * The rebuild happens on a pass of its own, so a summary that cannot be written never stops or holds a job: the job
 * stays noted and the next pass rebuilds it.
 *
 * The rebuilds after runs and the hourly sweep run one after the other, never at once: a sweep that read a job's
 * runs before one ended would otherwise write its summary over the one rebuilt after that run.
 *
 * Whoever needs to know a job's run is over (the error log reads its failed attempts) is told after each rebuild of
 * the job's summary, whether that rebuild was written or not.
 */
@Injectable()
export class AdminJobSummaryRefresher {
	private readonly ran = new Set<string>();
	/** The rebuild in progress, which the next one waits for. Never rejects. */
	private rebuilding: Promise<unknown> = Promise.resolve();
	private readonly runOverListeners: Array<(jobId: string) => void> = [];

	constructor(
		private readonly scheduler: SchedulerService,
		private readonly summaries: AdminJobSummaryService
	) {}

	/** Notes a job whose run is starting, so its summary is rebuilt once the run is over. */
	noteRun(jobId: string): void {
		this.ran.add(jobId);
	}

	/**
	 * Calls the listener with each job whose run is over, after its summary is rebuilt. A listener that throws is left
	 * out for that job, and never holds or fails the rebuild.
	 */
	onRunOver(listener: (jobId: string) => void): void {
		this.runOverListeners.push(listener);
	}

	/**
	 * Rebuilds the summary of each noted job whose run is over, once a rebuild in progress ends. A job still running
	 * stays noted.
	 *
	 * @throws Error naming the jobs whose summary could not be rebuilt; they stay noted for the next pass.
	 */
	refreshRan(): Promise<void> {
		return this.afterRebuildInProgress(() => this.refreshRanNow());
	}

	/**
	 * Rebuilds every summary, once a rebuild in progress ends: the jobs this process registers and every job
	 * summarized before.
	 */
	refreshAll(): Promise<void> {
		return this.afterRebuildInProgress(async () => {
			const declared = this.scheduler.listJobs().map(toDeclaredJob);
			await this.summaries.refreshAll(declared);
		});
	}

	/** Runs the rebuild once the one in progress ends, whether that one failed or not. */
	private afterRebuildInProgress(rebuild: () => Promise<void>): Promise<void> {
		const next = this.rebuilding.then(rebuild);
		this.rebuilding = next.catch(() => undefined);
		return next;
	}

	private async refreshRanNow(): Promise<void> {
		if (this.ran.size === 0) {
			return;
		}
		const failures: string[] = [];
		for (const jobId of [...this.ran]) {
			// Read as each job is reached, not once for all: a job may start while an earlier summary is rebuilt.
			const job = this.registeredJob(jobId);
			if (job?.running) {
				continue;
			}
			const failure = await this.refreshOne(jobId, job);
			this.tellRunOver(jobId);
			if (failure !== null) {
				failures.push(failure);
			}
		}
		if (failures.length > 0) {
			throw new Error(`the summaries of ${failures.join('; ')} were not rebuilt`);
		}
	}

	private tellRunOver(jobId: string): void {
		for (const listener of this.runOverListeners) {
			try {
				listener(jobId);
			} catch {
				// The listener's own failure: the rebuild and the other listeners go on.
			}
		}
	}

	/** The job as this process's scheduler has it now, or none for a job it does not register. */
	private registeredJob(jobId: string): SchedulerJobDescriptor | undefined {
		return this.scheduler.listJobs().find((job) => job.id === jobId);
	}

	/** @returns Why the job's summary was not rebuilt, or null when it was. */
	private async refreshOne(jobId: string, job: SchedulerJobDescriptor | undefined): Promise<string | null> {
		// Taken off before the rebuild, so a run that starts during it notes the job again.
		this.ran.delete(jobId);
		try {
			await this.summaries.refresh(jobId, declaredFor(job));
			return null;
		} catch (error) {
			this.ran.add(jobId);
			return `"${jobId}" (${messageOf(error)})`;
		}
	}
}
