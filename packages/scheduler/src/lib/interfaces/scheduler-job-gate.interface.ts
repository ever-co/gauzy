import { SchedulerRunStartTrigger } from './scheduler-run-options.interface';

/**
 * The seam through which an operator's control of a job reaches the scheduler.
 *
 * The scheduler stores nothing about who paused which job: that control belongs to the process that keeps it, which
 * answers through this port. The runner asks the gate once before a run's first attempt, and a paused job's run
 * does not start: it is recorded as a skipped tick with the reason "paused", and a run already in flight finishes.
 *
 * **It is optional and off by default.** With no gate attached every job runs exactly as it did before the seam
 * existed, on the same ticks and with the same records.
 *
 * **A failing gate never stops a run.** A gate that throws, rejects or does not answer within five seconds is logged
 * and the run goes on as if no gate were attached: a control store that cannot be read must not stop every pass of a
 * process.
 */

/** One run about to start, as the gate is asked about it. */
export interface SchedulerJobTick {
	/** The resolved scheduled-job id. */
	jobId: string;
	/** What caused the run: a tick of the job's own schedule, a start-up pass, or a caller's manual run. */
	trigger: SchedulerRunStartTrigger;
	/** Who asked for the run, when the caller said. */
	requestedBy?: string;
}

/** What the gate answers about one run. */
export interface SchedulerJobGateDecision {
	/** True when the job is paused: the run does not start and is recorded as skipped. */
	paused: boolean;
}

/** What a job control must be able to answer for the scheduler. */
export interface SchedulerJobGate {
	/**
	 * Decides whether a run may start.
	 *
	 * Asked once per run, before its first attempt. A retry of a run that already started is not asked again, so a
	 * pause never cuts a run short. The trigger is passed on so the control decides whether a manual run of a paused
	 * job goes through.
	 *
	 * @param tick The job and what caused the run.
	 * @returns Whether the job is paused.
	 */
	beforeRun(tick: SchedulerJobTick): Promise<SchedulerJobGateDecision>;
}
