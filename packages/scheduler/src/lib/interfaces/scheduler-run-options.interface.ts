import { SchedulerRunHandle, SchedulerRunTrigger } from './scheduler-run-recorder.interface';

/**
 * What can cause a run to start. A retry is left out: it is a later attempt of a run that already started, and the
 * runner names it so itself.
 */
export type SchedulerRunStartTrigger = Exclude<SchedulerRunTrigger, 'RETRY'>;

/**
 * What a caller states about a run it starts itself, such as an operator's "run now".
 *
 * Both members are optional, and a run started without them is recorded exactly as before they existed: as a
 * `SCHEDULED` run that nobody asked for.
 */
export interface SchedulerRunOptions {
	/** What caused the run. `SCHEDULED` when absent. */
	trigger?: SchedulerRunStartTrigger;
	/** Who asked for the run, in the caller's own terms (a user id or a name). Recorded with every attempt. */
	requestedBy?: string;
	/**
	 * Told once, when the run starts, before its job runs: with the ledger row its first attempt opened, or null when
	 * no ledger recorded it. Never told for a run that did not start (paused, held by another run, or refused by the
	 * ledger), so a caller knows which run is its own. A listener that throws, or whose promise rejects, is logged and
	 * the run goes on; the run never waits for it.
	 */
	onStart?: (firstAttempt: SchedulerRunHandle | null) => void;
}
