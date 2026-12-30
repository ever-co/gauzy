/** How far a switch of the running timer (to another task, project, team or note) got when it failed. */
export enum TimerSwitchStage {
	/** Nothing was stopped: the entry the timer was running goes on. */
	NOT_STOPPED = 'not-stopped',
	/** The running entry was stopped with its time saved, and the next one could not be started. */
	STOPPED = 'stopped'
}

/** A switch of the running timer that failed, with how far it got and why. */
export class TimerSwitchError extends Error {
	/**
	 * @param stopped The entry that was stopped, when the stage is `STOPPED`: the next switch starts the next entry
	 * without sending the stop again (`switchTimer`'s `stopped`).
	 */
	constructor(
		public readonly stage: TimerSwitchStage,
		public readonly reason: unknown,
		public readonly stopped?: unknown
	) {
		super(reasonOf(reason));
		this.name = 'TimerSwitchError';
	}
}

/** The reason a request failed, as the server or the network gave it. */
export function reasonOf(error: unknown): string {
	if (error === null || error === undefined) {
		return 'no reason was given';
	}
	const failure = error as { error?: { message?: unknown }; message?: unknown } | null | undefined;
	const message = failure?.error?.message ?? failure?.message;
	if (Array.isArray(message)) {
		return message.join(', ');
	}
	if (typeof message === 'string' && message) {
		return message;
	}
	// An object without a message would read "[object Object]"
	return typeof error === 'object' ? 'no reason was given' : String(error);
}

export interface ITimerSwitchScope {
	organizationId?: string;
	tenantId?: string;
	organizationContactId?: string;
	projectId?: string;
}

/**
 * The scope of the entry a switch stops: the last synced interval's. Before the timer's first slot is uploaded there is
 * no synced interval yet, and the switch then takes the timer's project and the organization signed in to, so a switch
 * in a timer's first minutes behaves as a later one.
 */
export function switchScope(
	interval: ITimerSwitchScope | null | undefined,
	timer: { projectId?: string } | null | undefined,
	signedIn: { organizationId?: string; tenantId?: string }
): ITimerSwitchScope {
	return {
		organizationId: interval?.organizationId ?? signedIn.organizationId,
		tenantId: interval?.tenantId ?? signedIn.tenantId,
		organizationContactId: interval?.organizationContactId,
		projectId: interval?.projectId ?? timer?.projectId
	};
}

/**
 * Runs a switch: stops the running entry (when one runs), runs what goes between, then starts the next. A failure says
 * how far it got, so the timer is left running on what it ran or stopped with its time saved, never in between. What
 * follows the start (today's total, the local timer's selection, the task's status) cannot undo it: a failure there is
 * reported, and the next entry runs.
 */
export async function switchTimer<P, B, C>(steps: {
	stop: (() => Promise<P>) | null;
	/**
	 * The entry an earlier switch stopped before its next entry failed to start. The server runs nothing to stop, so
	 * no stop is sent again (it would be refused), and this entry is the switch's previous one.
	 */
	stopped?: P | null;
	between?: () => Promise<B>;
	start: () => Promise<C>;
	after: Array<() => Promise<unknown>>;
	afterFailed: (error: unknown) => void;
}): Promise<{ previous: P | null; between: B | undefined; current: C }> {
	let previous: P | null = steps.stopped ?? null;
	// No entry held (undefined or null): the running entry, if any, is stopped first
	const held = previous !== null;
	let stage = held ? TimerSwitchStage.STOPPED : TimerSwitchStage.NOT_STOPPED;
	if (!held && steps.stop) {
		try {
			previous = await steps.stop();
		} catch (error) {
			throw new TimerSwitchError(TimerSwitchStage.NOT_STOPPED, error);
		}
		stage = TimerSwitchStage.STOPPED;
	}
	let between: B | undefined;
	let current: C;
	try {
		between = steps.between ? await steps.between() : undefined;
		current = await steps.start();
	} catch (error) {
		throw new TimerSwitchError(stage, error, stage === TimerSwitchStage.STOPPED ? previous : undefined);
	}
	for (const step of steps.after) {
		try {
			await step();
		} catch (error) {
			steps.afterFailed(error);
		}
	}
	return { previous, between, current };
}

/** The timer as a failed switch finds it. */
export interface ITimerAfterSwitch<P> {
	/** The entry an earlier switch stopped and the timer still holds, or null. */
	held: P | null;
	/** Whether the timer runs now. */
	running: boolean;
	/** Whether the timer is still on the run the switch began in: no stop has landed since. */
	sameRun: boolean;
}

/** What a failed switch leaves, for the timer to go on from. */
export interface IFailedSwitch<P> {
	/** Whether the entry that ran was stopped on the server. */
	stopped: boolean;
	/** The stopped entry to keep, so the next switch only starts the next one; null when there is none to keep. */
	entry: P | null;
	/** Whether the form shows the selection from before the switch again. */
	restoresSelection: boolean;
	/**
	 * Whether the failure sets the timer's state (the processing lock, the ignition) to what the timer is now. A newer
	 * run that started meanwhile set its own, and keeps it.
	 */
	settles: boolean;
}

/**
 * What a failed switch leaves, for the timer to go on from:
 * - The switch failed after its stop: stopped, with the entry it stopped.
 * - It failed before it ran (reading the timer to switch failed) while an earlier switch had stopped the entry
 *   already: still stopped, with that entry.
 * - Otherwise nothing stopped, and the form shows the selection the timer runs on again.
 * The entry is kept only while the timer runs. A stop that landed during the switch ended the run it began in: the
 * switch leaves nothing of its own then, neither an entry nor a selection, and the entry the timer holds now (null, or
 * one of a newer run) stays.
 */
export function failedSwitch<P>(error: unknown, timer: ITimerAfterSwitch<P>): IFailedSwitch<P> {
	const { held, running, sameRun } = timer;
	const isSwitchError = error instanceof TimerSwitchError;
	const stopped = isSwitchError ? error.stage === TimerSwitchStage.STOPPED : running && held !== null;
	if (!sameRun) {
		return { stopped, entry: held, restoresSelection: false, settles: !running };
	}
	const keepsEntry = stopped && running;
	const stoppedNow = isSwitchError ? (error.stopped as P | undefined) : undefined;
	const entry = keepsEntry ? (stoppedNow ?? held) : null;
	return { stopped, entry, restoresSelection: !stopped, settles: true };
}

/**
 * What the person is told after a failed switch, with the reason it failed.
 *
 * @param reason Why it failed (see `reasonOf`).
 * @param outcome What the switch left (see `failedSwitch`), and the timer now.
 */
export function failedSwitchNotice(
	reason: string,
	outcome: { stopped: boolean; running: boolean; sameRun: boolean }
): string {
	if (!outcome.sameRun) {
		return `The timer was stopped while it switched, so the switch was dropped: ${reason}.`;
	}
	if (!outcome.running) {
		return `The timer could not start: ${reason}. Try again.`;
	}
	const what = outcome.stopped
		? 'The previous entry was stopped and saved, but the new one could not start'
		: 'The timer could not switch and goes on with the previous entry';
	return `${what}: ${reason}. Try the switch again.`;
}

/**
 * The entry a failed switch stopped, when the server status the timer read last still shows that entry running: the
 * read came before the switch, and the server runs nothing now. A stop then saves this entry and sends none, which the
 * server would refuse (the timer would then leave the stop to be sent again offline). There is none when the status
 * shows another entry running or nothing running, or no entry is held: the stop goes on as before.
 *
 * @param held The entry a failed switch stopped, kept while the timer runs (see `failedSwitch`).
 * @param status The server's timer status as the timer read it last.
 */
export function stoppedBySwitch<P extends { id?: unknown }>(
	held: P | null,
	status: { running?: boolean; lastLog?: { id?: unknown } | null } | null | undefined
): P | null {
	const showsHeldRunning = !!status?.running && held?.id !== undefined && status.lastLog?.id === held.id;
	return showsHeldRunning ? held : null;
}

/**
 * The entry a failed switch stopped, when the server status the timer read last shows it as the last entry, stopped:
 * the server saved it, so the local stop of that entry is synced, with its duration. There is none when the status
 * shows an entry running, or another last entry, or no entry is held.
 *
 * @param held The entry a failed switch stopped, kept while the timer runs (see `failedSwitch`).
 * @param status The server's timer status as the timer read it last.
 */
export function shownStoppedBySwitch<P extends { id?: unknown }>(
	held: P | null,
	status: { running?: boolean; lastLog?: { id?: unknown } | null } | null | undefined
): P | null {
	const showsHeldStopped = !!status && !status.running && held?.id !== undefined && status.lastLog?.id === held.id;
	return showsHeldStopped ? held : null;
}
