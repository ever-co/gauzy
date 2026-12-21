/** How far a switch of the running timer (to another task, project, team or note) got when it failed. */
export enum TimerSwitchStage {
	/** Nothing was stopped: the entry the timer was running goes on. */
	NOT_STOPPED = 'not-stopped',
	/** The running entry was stopped with its time saved, and the next one could not be started. */
	STOPPED = 'stopped'
}

/** A switch of the running timer that failed, with how far it got and why. */
export class TimerSwitchError extends Error {
	constructor(
		public readonly stage: TimerSwitchStage,
		public readonly reason: unknown
	) {
		super(reasonOf(reason));
		this.name = 'TimerSwitchError';
	}
}

/** The reason a request failed, as the server or the network gave it. */
export function reasonOf(error: unknown): string {
	const failure = error as { error?: { message?: unknown }; message?: unknown } | null | undefined;
	const message = failure?.error?.message ?? failure?.message;
	if (Array.isArray(message)) {
		return message.join(', ');
	}
	return typeof message === 'string' && message ? message : String(error);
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
	between?: () => Promise<B>;
	start: () => Promise<C>;
	after: Array<() => Promise<unknown>>;
	afterFailed: (error: unknown) => void;
}): Promise<{ previous: P | null; between: B | undefined; current: C }> {
	let previous: P | null = null;
	if (steps.stop) {
		try {
			previous = await steps.stop();
		} catch (error) {
			throw new TimerSwitchError(TimerSwitchStage.NOT_STOPPED, error);
		}
	}
	const stage = steps.stop ? TimerSwitchStage.STOPPED : TimerSwitchStage.NOT_STOPPED;
	let between: B | undefined;
	let current: C;
	try {
		between = steps.between ? await steps.between() : undefined;
		current = await steps.start();
	} catch (error) {
		throw new TimerSwitchError(stage, error);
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
