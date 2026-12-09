import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { AdminJobRunRequestStatus } from '@gauzy/contracts';
import { runInMikroOrmContext } from '@gauzy/core';
import { SchedulerJobDescriptor, SchedulerRunHandle, SchedulerRunOptions, SchedulerService } from '@gauzy/scheduler';
import { AdminJobRunRequestService } from '../jobs/admin-job-run-request.service';
import { IAdminJobRunRequestOutcome, IAdminJobRunRequestView } from '../jobs/admin-jobs.types';
import { ADMIN_CONSOLE_NODE_ID } from './admin-console-node';
import { messageOf } from './repeating-pass';

/** What the scheduler told a request's run about itself: whether it started, and the ledger row it opened. */
interface IRunStart {
	started: boolean;
	firstAttempt: SchedulerRunHandle | null;
}

/** Whether this process can run the job now: registered here, enabled, and not running. */
function isRunnable(job: SchedulerJobDescriptor): boolean {
	return job.enabled && !job.running;
}

/**
 * The run an operator's request asks for: a manual run, naming the operator when the request does, and telling the
 * request when its own run starts.
 */
function runOptionsOf(request: IAdminJobRunRequestView, start: IRunStart): SchedulerRunOptions {
	const onStart = (firstAttempt: SchedulerRunHandle | null) => {
		start.started = true;
		start.firstAttempt = firstAttempt;
	};
	if (request.requestedById) {
		return { trigger: 'MANUAL', requestedBy: request.requestedById, onStart };
	}
	return { trigger: 'MANUAL', onStart };
}

/**
 * What a request records once its run is over: `DONE` with its first attempt, `REFUSED` when the run never started,
 * or nothing when it ran unrecorded.
 */
function outcomeOf(start: IRunStart): IAdminJobRunRequestOutcome | null {
	if (!start.started) {
		return { status: AdminJobRunRequestStatus.REFUSED, executionId: null };
	}
	if (start.firstAttempt) {
		return { status: AdminJobRunRequestStatus.DONE, executionId: start.firstAttempt.id };
	}
	return null;
}

/**
 * Takes the operators' pending run requests of the jobs this process holds, and runs each once.
 *
 * Every ten seconds a pass reads the pending requests and takes those of jobs registered and enabled here, in a
 * process whose scheduler runs jobs. Taking is one conditional write, so of several worker nodes exactly one takes a
 * request, and each request's run starts as soon as it is taken, before the next one is taken. A job running in this
 * process is left pending for a later pass, so its request runs after the run in flight: whether it runs is read
 * before each take, and again once the take is written, since a scheduled tick may start the job during the write; a
 * request taken for a job that started meanwhile is given back, pending. The run is the scheduler's own `triggerNow`
 * with the trigger "manual" and the operator as requester, so it goes through the job gate and the run ledger like any
 * other run, and the pass does not wait for it.
 *
 * Once the run is over, the request records what the scheduler told its own run: `DONE` with the ledger row of its
 * first attempt, whatever its outcome, or `REFUSED` when it never started because another run held the job. A run the
 * ledger could not record leaves the request `TAKEN`, and the log says so.
 *
 * Its reads and writes run in a MikroORM request context of their own under DB_ORM=mikro-orm, and the run it starts
 * outside them, as a scheduled tick runs.
 */
@Injectable()
export class AdminRunRequestTaker {
	private readonly logger = new Logger(AdminRunRequestTaker.name);
	private readonly runs = new Set<Promise<void>>();
	private stopped = false;
	/** Set once shutdown stopped waiting for this taker's pass: see {@link abandon}. */
	private abandoned = false;

	constructor(
		private readonly scheduler: SchedulerService,
		private readonly requests: AdminJobRunRequestService,
		@Inject(ADMIN_CONSOLE_NODE_ID) private readonly nodeId: string,
		/** Opens the MikroORM request context its reads and writes run in under DB_ORM=mikro-orm. */
		@Optional() private readonly orm?: MikroORM
	) {}

	/** One pass: takes the pending requests this process can run now, and starts each run as it is taken. */
	async takePending(): Promise<void> {
		if (!this.scheduler.isEnabled()) {
			return;
		}
		const anyRunnable = this.scheduler.listJobs().some(isRunnable);
		if (!anyRunnable) {
			return;
		}
		const pending = await runInMikroOrmContext(this.orm, () => this.requests.listPending());
		for (const request of pending) {
			// Checked before each take: once the process stops, the rest stay pending for another worker.
			if (this.stopped) {
				return;
			}
			// Read before each take, not once for the pass: a scheduled tick may start the job while earlier requests
			// are taken.
			if (this.isRunnableNow(request.jobId)) {
				await this.takeAndStart(request);
			}
		}
	}

	/** Takes no further request, from this call on, for the process is stopping. */
	stopTaking(): void {
		this.stopped = true;
	}

	/**
	 * Starts no further run, from this call on: shutdown stopped waiting for the pass in flight. A take that lands
	 * afterwards gives its request back, pending, rather than start a run while the process closes its connections.
	 * (While shutdown still waits, the request the pass is taking runs, and shutdown waits for that run too.)
	 */
	abandon(): void {
		this.stopped = true;
		this.abandoned = true;
	}

	/** Resolves once every run this taker started has recorded its request. */
	async idle(): Promise<void> {
		await Promise.all([...this.runs]);
	}

	/** Whether this process can run the job now: registered here, enabled, and not running. */
	private isRunnableNow(jobId: string): boolean {
		const job = this.scheduler.listJobs().find((registered) => registered.id === jobId);
		return job !== undefined && isRunnable(job);
	}

	/**
	 * Takes the request, and starts its run outside the context the take ran in.
	 *
	 * A scheduled tick may start the job while the take is written. The run would then be skipped as an overlap and
	 * the request refused, so the request is given back, pending, for a later pass to take once that tick is over (on
	 * another worker node, a pass there may take it sooner, and the ledger refuses it while this run is live). The
	 * second read and the call that starts the run happen in the same turn, with nothing awaited between them. A
	 * request taken once shutdown stopped waiting (see {@link abandon}) is given back too.
	 */
	private async takeAndStart(request: IAdminJobRunRequestView): Promise<void> {
		const isOurs = await runInMikroOrmContext(this.orm, () => this.requests.take(request.id, this.nodeId));
		if (!isOurs) {
			return;
		}
		if (this.abandoned || !this.isRunnableNow(request.jobId)) {
			try {
				await runInMikroOrmContext(this.orm, () => this.requests.giveBack(request.id, this.nodeId));
			} catch (error) {
				// Not given back (the database failed, or refused a second pending request of the job written
				// meanwhile): nothing would ever move a taken request with no run on, so it is refused instead.
				this.logger.warn(
					`Run request ${request.id} of "${request.jobId}" could not be given back, so it is refused: ${messageOf(error)}`
				);
				await runInMikroOrmContext(this.orm, () =>
					this.settle(request, { started: false, firstAttempt: null })
				);
			}
			return;
		}
		this.logger.log(`Running "${request.jobId}" now, as run request ${request.id} asks.`);
		this.track(this.runAndSettle(request));
	}

	private track(run: Promise<void>): void {
		this.runs.add(run);
		void run.finally(() => this.runs.delete(run));
	}

	private async runAndSettle(request: IAdminJobRunRequestView): Promise<void> {
		const start: IRunStart = { started: false, firstAttempt: null };
		try {
			await this.scheduler.triggerNow(request.jobId, runOptionsOf(request, start));
		} catch {
			// The run's own failure: the scheduler logged it and the ledger holds it, so the request records it below.
		}
		try {
			await runInMikroOrmContext(this.orm, () => this.settle(request, start));
		} catch (error) {
			this.logger.warn(
				`Run request ${request.id} of "${request.jobId}" ran, but stays taken: ${messageOf(error)}`
			);
		}
	}

	private async settle(request: IAdminJobRunRequestView, start: IRunStart): Promise<void> {
		const outcome = outcomeOf(start);
		if (!outcome) {
			this.logger.warn(
				`Run request ${request.id} of "${request.jobId}" has no run in the ledger, so it stays taken.`
			);
			return;
		}
		await this.requests.settle(request.id, outcome);
	}
}
