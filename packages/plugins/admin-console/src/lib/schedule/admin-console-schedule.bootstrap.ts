import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { runInMikroOrmContext } from '@gauzy/core';
import { SchedulerService } from '@gauzy/scheduler';
import { AdminConsoleUsage } from './admin-console-usage';
import { AdminJobGate } from './admin-job-gate';
import { AdminJobSummaryRefresher } from './admin-job-summary-refresher';
import { AdminRunRequestTaker } from './admin-run-request-taker';
import { AdminWorkerHeartbeatWriter } from './admin-worker-heartbeat-writer';
import { RepeatingPass } from './repeating-pass';

/** How often the pauses are read, the run requests taken and the summaries of finished runs rebuilt. */
export const ADMIN_CONSOLE_POLL_MS = 10_000;

/** How often this worker reports itself. */
export const ADMIN_CONSOLE_HEARTBEAT_MS = 30_000;

/** How often every job summary is rebuilt from the ledger. */
export const ADMIN_CONSOLE_SUMMARY_SWEEP_MS = 60 * 60_000;

/** How often the worker reads whether a tenant uses the console. */
export const ADMIN_CONSOLE_USAGE_CHECK_MS = 60_000;

/**
 * How long shutdown waits, in all, for the passes in progress to end and for the manual runs in flight to end and
 * record their requests: well under the half minute a container is commonly given to stop, so neither a stuck job nor
 * a stuck database call holds a restart.
 */
export const ADMIN_CONSOLE_SHUTDOWN_DRAIN_MS = 20_000;

/** Whether the work ends within the bound: true once it settled, false when the bound passed first. */
async function settlesWithin(work: Promise<unknown>, boundMs: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const bound = new Promise<boolean>((resolve) => {
		timer = setTimeout(() => resolve(false), Math.max(boundMs, 0));
		timer.unref?.();
	});
	try {
		return await Promise.race([work.then(() => true), bound]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The console's worker half, wired into this process's scheduler.
 *
 * Nothing of it runs while no tenant uses the console: whether one does is read at boot and once a minute, and until
 * one does, every pass is a no-op that reads and writes nothing, and the job gate holds nothing, so every job runs as
 * without the console. Once a tenant switches it on, the passes act from their next tick, and the heartbeat and the
 * summary sweep run at once; once none does, the gate lets every job through again.
 *
 * The job gate is attached when the module starts, before the scheduler's start-up pass, and the runs it is asked
 * about wait for the first reads. The passes run on timers of their own: the pauses, the run requests and the
 * summaries of finished runs every ten seconds, the heartbeat every thirty seconds, every summary hourly. Each logs
 * its own failures, so none of them stops, holds or changes a job's run.
 *
 * A pass runs outside any request, and under DB_ORM=mikro-orm MikroORM refuses its global EntityManager there: each
 * pass, the first reads included, runs in a MikroORM request context of its own.
 *
 * At shutdown nothing new starts, and the passes in progress and the manual runs in flight share
 * {@link ADMIN_CONSOLE_SHUTDOWN_DRAIN_MS} to end, the runs to record their requests, before the database closes: a
 * pass or a run still going then is logged and left behind, and the request of such a run stays taken. The run
 * request taker opens its own MikroORM context around its reads and writes, so the run it starts is no more in one
 * than a scheduled tick.
 */
@Injectable()
export class AdminConsoleScheduleBootstrap implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
	private readonly logger = new Logger(AdminConsoleScheduleBootstrap.name);
	private readonly usageCheck: RepeatingPass;
	private readonly controls: RepeatingPass;
	private readonly heartbeat: RepeatingPass;
	private readonly summarySweep: RepeatingPass;
	private readonly passes: RepeatingPass[];
	private started = false;
	private stopping = false;

	constructor(
		private readonly scheduler: SchedulerService,
		private readonly gate: AdminJobGate,
		private readonly refresher: AdminJobSummaryRefresher,
		private readonly usage: AdminConsoleUsage,
		private readonly taker: AdminRunRequestTaker,
		heartbeatWriter: AdminWorkerHeartbeatWriter,
		/** Opens the MikroORM request context each pass runs in under DB_ORM=mikro-orm. */
		@Optional() private readonly orm?: MikroORM
	) {
		this.usageCheck = new RepeatingPass('console usage', ADMIN_CONSOLE_USAGE_CHECK_MS, () =>
			this.inContext(() => this.checkUsage())
		);
		this.controls = new RepeatingPass('job controls', ADMIN_CONSOLE_POLL_MS, () =>
			this.inContext(() => this.readControls())
		);
		this.heartbeat = new RepeatingPass('heartbeat', ADMIN_CONSOLE_HEARTBEAT_MS, () =>
			this.whileInUse(() => heartbeatWriter.beat())
		);
		this.summarySweep = new RepeatingPass('job summary sweep', ADMIN_CONSOLE_SUMMARY_SWEEP_MS, () =>
			this.whileInUse(() => refresher.refreshAll())
		);
		this.passes = [
			this.usageCheck,
			this.controls,
			new RepeatingPass('run requests', ADMIN_CONSOLE_POLL_MS, () => this.whileOn(() => taker.takePending())),
			new RepeatingPass('job summaries', ADMIN_CONSOLE_POLL_MS, () =>
				this.whileInUse(() => refresher.refreshRan())
			),
			this.heartbeat,
			this.summarySweep
		];
	}

	/** Attaches the job gate, holding the runs it is asked about until the first reads end. */
	onModuleInit(): void {
		this.gate.onRun((jobId) => this.refresher.noteRun(jobId));
		this.gate.holdRunsUntil(this.firstReads());
		this.scheduler.attachJobGate(this.gate);
	}

	/** Starts every pass, and reports this worker and rebuilds the summaries now when a tenant uses the console. */
	onApplicationBootstrap(): void {
		this.started = true;
		for (const pass of this.passes) {
			pass.start();
		}
		this.startConsoleWork();
	}

	/**
	 * Starts nothing more, detaches the gate so every job runs as without the console, and waits a bounded time for
	 * the passes in progress to end and for the manual runs in flight to record their requests.
	 */
	async onModuleDestroy(): Promise<void> {
		this.stopping = true;
		this.taker.stopTaking();
		this.scheduler.attachJobGate(null);
		const deadline = Date.now() + ADMIN_CONSOLE_SHUTDOWN_DRAIN_MS;
		await this.stopPasses(deadline);
		await this.drainManualRuns(deadline);
	}

	/** Whether a tenant uses the console, then the pauses: never rejects. */
	private async firstReads(): Promise<void> {
		await this.usageCheck.runOnce();
		await this.controls.runOnce();
	}

	private async checkUsage(): Promise<void> {
		const wasOn = this.usage.isOn();
		const isOn = await this.usage.refresh();
		const turnedOn = isOn && !wasOn;
		if (!turnedOn) {
			return;
		}
		if (this.started) {
			this.startConsoleWork();
		}
	}

	/** The pauses while a tenant uses the console; none otherwise, so the gate lets every job run. */
	private async readControls(): Promise<void> {
		if (!this.usage.isOn()) {
			this.gate.clear();
			return;
		}
		await this.gate.refresh();
	}

	/** The work, in a MikroORM request context of its own, while a tenant uses the console. */
	private whileInUse(work: () => Promise<void>): Promise<void> {
		return this.whileOn(() => this.inContext(work));
	}

	private async whileOn(work: () => Promise<void>): Promise<void> {
		if (!this.usage.isOn()) {
			return;
		}
		await work();
	}

	private inContext<T>(work: () => Promise<T>): Promise<T> {
		return runInMikroOrmContext(this.orm, work);
	}

	private async stopPasses(deadline: number): Promise<void> {
		const stops = Promise.all(this.passes.map((pass) => pass.stop()));
		const stopped = await settlesWithin(stops, deadline - Date.now());
		if (stopped) {
			return;
		}
		// Shutdown no longer waits for that pass: a request it takes from now on is given back, not run while the
		// process closes its connections.
		this.taker.abandon();
		this.logger.warn(
			`A console pass was still going ${ADMIN_CONSOLE_SHUTDOWN_DRAIN_MS} ms after shutdown began: shutdown goes on without it.`
		);
	}

	private async drainManualRuns(deadline: number): Promise<void> {
		const drained = await settlesWithin(this.taker.idle(), deadline - Date.now());
		if (drained) {
			return;
		}
		this.logger.warn(
			`A manual run was still going ${ADMIN_CONSOLE_SHUTDOWN_DRAIN_MS} ms after shutdown began: its request stays taken.`
		);
	}

	private startConsoleWork(): void {
		if (this.stopping) {
			return;
		}
		if (!this.usage.isOn()) {
			return;
		}
		void this.heartbeat.runOnce();
		void this.summarySweep.runOnce();
	}
}
