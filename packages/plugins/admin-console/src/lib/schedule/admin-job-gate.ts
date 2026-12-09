import { Injectable, Logger } from '@nestjs/common';
import { SchedulerJobGate, SchedulerJobGateDecision, SchedulerJobTick } from '@gauzy/scheduler';
import { AdminJobControlService } from '../jobs/admin-job-control.service';
import { messageOf } from './repeating-pass';

/**
 * Told the id of each job the gate lets run, as the run is about to start. A tick the gate holds is not told: it runs
 * nothing, and the ledger row it leaves is a skip no summary counts.
 */
export type AdminJobRunListener = (jobId: string) => void;

/**
 * The scheduler's job gate, answered from the operators' pauses (`admin_job_control`).
 *
 * The pauses are read into memory by a pass of their own, every ten seconds, so a pause holds on every process
 * within one pass. A run is answered from the last read and never from a query of its own: the gate adds no wait and
 * no failure to a run, and with no control row it lets every run through exactly as when no gate is attached. A read
 * that fails keeps the pauses read before it, so an operator's pause does not lapse while the table cannot be read.
 *
 * A pause holds a job's ticks: the scheduled ones, the start-up pass and fan-out. An operator's "run now" (`MANUAL`)
 * runs once while the job stays paused, as the plan has the run request taker call the scheduler. A schedule
 * override is not applied here: the scheduler's gate answers pause only.
 */
@Injectable()
export class AdminJobGate implements SchedulerJobGate {
	private readonly logger = new Logger(AdminJobGate.name);
	private pausedJobIds: ReadonlySet<string> = new Set();
	private firstRead: Promise<void> = Promise.resolve();
	private readonly listeners: AdminJobRunListener[] = [];

	constructor(private readonly controls: AdminJobControlService) {}

	/** Reads the operators' pauses into memory. */
	async refresh(): Promise<void> {
		const controls = await this.controls.listControls();
		const paused = controls.filter((control) => control.paused).map((control) => control.jobId);
		this.pausedJobIds = new Set(paused);
	}

	/** Forgets every pause, so every run goes through: while no tenant uses the console. */
	clear(): void {
		this.pausedJobIds = new Set();
	}

	/**
	 * Holds the runs asked about before the first read of the pauses ends, so a job paused before this process
	 * started is not run by a tick that fires while it boots. The runner bounds that wait; the read never rejects.
	 *
	 * @param read The first read of the pauses.
	 */
	holdRunsUntil(read: Promise<void>): void {
		this.firstRead = read;
	}

	/** Adds a listener told of each run the gate lets through. A listener that throws is logged and ignored. */
	onRun(listener: AdminJobRunListener): void {
		this.listeners.push(listener);
	}

	/** Whether the job is paused for this run. */
	async beforeRun(tick: SchedulerJobTick): Promise<SchedulerJobGateDecision> {
		await this.firstRead;
		const paused = this.holds(tick);
		if (!paused) {
			this.tell(tick.jobId);
		}
		return { paused };
	}

	private holds(tick: SchedulerJobTick): boolean {
		const isOperatorRun = tick.trigger === 'MANUAL';
		if (isOperatorRun) {
			return false;
		}
		return this.pausedJobIds.has(tick.jobId);
	}

	private tell(jobId: string): void {
		for (const listener of this.listeners) {
			try {
				listener(jobId);
			} catch (error) {
				this.logger.warn(`A listener of the runs of "${jobId}" failed: ${messageOf(error)}`);
			}
		}
	}
}
