import { IHubstaffTimeSlotActivity, TimeLogType } from '@gauzy/contracts';

/** The longest window activities are read in, whatever the run's range. */
export const HUBSTAFF_ACTIVITY_WINDOW_DAYS = 7;

/** One stretch of time one person tracked on one project and task, built from Hubstaff's slots. */
export interface IHubstaffSession {
	/** The Hubstaff id the session is mapped under: stable for the same slots across imports. */
	readonly id: string;
	readonly date: string;
	readonly user_id: number;
	readonly project_id: number | null;
	readonly task_id: number | null;
	readonly logType: TimeLogType;
	readonly startedAt: Date;
	readonly stoppedAt: Date;
	readonly timeSlots: IHubstaffTimeSlotActivity[];
}

/** A slot's start and end, in milliseconds. */
function rangeOf(slot: IHubstaffTimeSlotActivity): { start: number; end: number } {
	const start = new Date(slot.starts_at).getTime();
	return { start, end: start + Math.max(0, Number(slot.tracked) || 0) * 1000 };
}

/**
 * Builds the sessions of imported time: slots are grouped by person, project and task, and the slots of one group
 * that overlap or touch become one session. Slots of two people, or of two tasks of one person, never share a
 * session, so each person's time log carries only that person's time and activity.
 *
 * A session is mapped under the id of the last slot, in Hubstaff's order, of the day its first slot is on: the same
 * id a single person's time was mapped under before, so time already imported is recognized.
 *
 * @param slots The activity slots Hubstaff answered, in its order.
 * @returns The sessions, ordered by person, project, task and start.
 */
export function sessionsFromSlots(slots: readonly IHubstaffTimeSlotActivity[]): IHubstaffSession[] {
	const groups = new Map<string, IHubstaffTimeSlotActivity[]>();
	for (const slot of slots ?? []) {
		if (!slot || slot.user_id === undefined || slot.user_id === null) {
			continue;
		}
		const key = `${slot.user_id}\u0000${slot.project_id ?? ''}\u0000${slot.task_id ?? ''}`;
		const group = groups.get(key);
		if (group) {
			group.push(slot);
		} else {
			groups.set(key, [slot]);
		}
	}

	const sessions: IHubstaffSession[] = [];
	for (const group of groups.values()) {
		// Hubstaff's order is kept within a session for its id; the merge itself works in time order.
		const ordered = group
			.map((slot, index) => ({ slot, index, ...rangeOf(slot) }))
			.sort((a, b) => a.start - b.start || a.index - b.index);

		let current: typeof ordered = [];
		let end = -Infinity;
		const close = () => {
			if (current.length) {
				sessions.push(toSession(current.sort((a, b) => a.index - b.index).map(({ slot }) => slot)));
			}
		};
		for (const entry of ordered) {
			if (current.length && entry.start > end) {
				close();
				current = [];
				end = -Infinity;
			}
			current.push(entry);
			end = Math.max(end, entry.end);
		}
		close();
	}

	return sessions.sort(
		(a, b) =>
			a.user_id - b.user_id ||
			(a.project_id ?? 0) - (b.project_id ?? 0) ||
			(a.task_id ?? 0) - (b.task_id ?? 0) ||
			a.startedAt.getTime() - b.startedAt.getTime()
	);
}

/** One session of slots already known to belong together, in Hubstaff's order. */
function toSession(slots: IHubstaffTimeSlotActivity[]): IHubstaffSession {
	const first = slots[0];
	let start = Infinity;
	let end = -Infinity;
	for (const slot of slots) {
		const range = rangeOf(slot);
		start = Math.min(start, range.start);
		end = Math.max(end, range.end);
	}
	const sameDay = slots.filter((slot) => slot.date === first.date);
	const last = sameDay[sameDay.length - 1] ?? first;

	return {
		id: String(last.id),
		date: first.date,
		user_id: first.user_id,
		project_id: first.project_id || null,
		task_id: first.task_id || null,
		// The kind of the session's last slot, as before: a session can hold tracked and manual time.
		logType: slots[slots.length - 1].client === 'windows' ? TimeLogType.TRACKED : TimeLogType.MANUAL,
		startedAt: new Date(start),
		stoppedAt: new Date(end),
		timeSlots: slots
	};
}

/**
 * Splits a range into windows of at most {@link HUBSTAFF_ACTIVITY_WINDOW_DAYS} days, as Hubstaff answers activities
 * for one window at a time.
 *
 * @param start The first day (`YYYY-MM-DD`).
 * @param end The day after the last (`YYYY-MM-DD`), as the existing range is given.
 * @returns The windows, each a start and a stop day.
 */
export function activityWindows(start: string, end: string): Array<{ start: string; stop: string }> {
	const day = 24 * 60 * 60 * 1000;
	const from = Date.parse(`${start}T00:00:00Z`);
	const to = Date.parse(`${end}T00:00:00Z`);
	// A range that ends before it starts reads nothing; a one-day range (or an end that is not a date) is read as given
	if (Number.isFinite(from) && Number.isFinite(to) && to < from) {
		return [];
	}
	if (!Number.isFinite(from) || !Number.isFinite(to) || to === from) {
		return Number.isFinite(from) ? [{ start, stop: end }] : [];
	}
	const windows: Array<{ start: string; stop: string }> = [];
	for (let at = from; at < to; at += HUBSTAFF_ACTIVITY_WINDOW_DAYS * day) {
		const stop = Math.min(to, at + HUBSTAFF_ACTIVITY_WINDOW_DAYS * day);
		windows.push({ start: new Date(at).toISOString().slice(0, 10), stop: new Date(stop).toISOString().slice(0, 10) });
	}
	return windows;
}

/** How close to a window's end a session must stop to be completed with the next window's slots. */
const WINDOW_EDGE_MS = 24 * 60 * 60 * 1000;

/**
 * Splits a window's sessions into those that are complete and those that may go on in the next window: a session
 * that stops within a day of the window's end (Hubstaff's days follow the organization's time zone) waits for the
 * next window's slots. In the last window every session is complete.
 *
 * @param sessions The window's sessions.
 * @param windowStop The day the window stops at (`YYYY-MM-DD`), or `undefined` for the last window.
 */
export function splitAtWindowEnd(
	sessions: readonly IHubstaffSession[],
	windowStop: string | undefined
): { ready: IHubstaffSession[]; open: IHubstaffSession[] } {
	const end = windowStop ? Date.parse(`${windowStop}T00:00:00Z`) : NaN;
	if (!Number.isFinite(end)) {
		return { ready: [...sessions], open: [] };
	}
	const ready: IHubstaffSession[] = [];
	const open: IHubstaffSession[] = [];
	for (const session of sessions) {
		(session.stoppedAt.getTime() > end - WINDOW_EDGE_MS ? open : ready).push(session);
	}
	return { ready, open };
}

/**
 * The sessions of each Hubstaff project, keyed by the project's Hubstaff id.
 *
 * @param sessions The sessions.
 */
export function sessionsByProject(sessions: readonly IHubstaffSession[]): Map<string, IHubstaffSession[]> {
	const byProject = new Map<string, IHubstaffSession[]>();
	for (const session of sessions) {
		const key = String(session.project_id);
		const list = byProject.get(key);
		if (list) {
			list.push(session);
		} else {
			byProject.set(key, [session]);
		}
	}
	return byProject;
}

/**
 * Slots without repeats: a slot carried over from a window is not counted twice when it is read again.
 *
 * @param slots The slots, possibly with repeats.
 */
export function uniqueSlots(slots: readonly IHubstaffTimeSlotActivity[]): IHubstaffTimeSlotActivity[] {
	const seen = new Set<string>();
	return slots.filter((slot) => {
		const key = String(slot?.id);
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

/** A Hubstaff time log stored for the person of a session, over or next to its time, as `planExtension` reads it. */
export interface IHubstaffStoredLog {
	readonly id: string;
	readonly startedAt: Date;
	readonly stoppedAt: Date;
	/** Imported by this connection: one of its sessions is mapped to the log. */
	readonly importedHere: boolean;
	/** Of the session's project and task. */
	readonly sameWork: boolean;
	/** On an approved or billed timesheet. */
	readonly locked: boolean;
	/** Changed by a person since this connection last imported time into it. */
	readonly edited: boolean;
	/** Holds every one of the session's time slots, as this connection imported them before. */
	readonly holdsSessionSlots: boolean;
}

/** Why a session leaves the stored time over it as it is, and is listed instead. */
export enum HubstaffSessionIssue {
	/** The time over it is a Hubstaff log of the same work that this connection did not import. */
	NOT_IMPORTED_HERE = 'not-imported-here',
	/** The log over it is on an approved or billed timesheet. */
	LOCKED = 'locked',
	/** The log over it was changed by a person after it was imported. */
	EDITED = 'edited',
	/**
	 * One of its time slots could not be saved: it is not marked imported, and the next import of its day tries it
	 * again (a sync run that left one keeps its days for the next full run).
	 */
	SLOTS_NOT_SAVED = 'slots-not-saved'
}

/** What a session does to the person's stored time (see `planExtension`). */
export type HubstaffSessionPlan =
	/** No imported log of the same work is over or next to it: a log of its own. */
	| { readonly kind: 'create' }
	/** A log imported here already holds its time: the session is mapped to it, and nothing else changes. */
	| { readonly kind: 'covered'; readonly log: IHubstaffStoredLog }
	/** One imported log of the same work is over or next to it: that log grows to hold both. */
	| { readonly kind: 'extend'; readonly log: IHubstaffStoredLog; readonly startedAt: Date; readonly stoppedAt: Date }
	/** It bridges imported logs of the same work: the first grows over all of them, the others are deleted (soft). */
	| {
			readonly kind: 'merge';
			readonly keep: IHubstaffStoredLog;
			readonly remove: readonly IHubstaffStoredLog[];
			readonly startedAt: Date;
			readonly stoppedAt: Date;
	  }
	/** A log over its time may not be changed: nothing is written, and the session is listed with the reason. */
	| { readonly kind: 'skip'; readonly reason: HubstaffSessionIssue; readonly logs: readonly IHubstaffStoredLog[] };

/**
 * Plans what a session does to the Hubstaff time already stored for its person, so that one person's time is never
 * stored twice and an import never changes time it must not:
 *
 * - a log this connection imported for the same work that holds all of the session's time holds it already (the
 *   same window imported again); when other logs it imported for that work still lie over that log, a merge grew it
 *   over them and stopped before deleting them, and the merge is finished: they are joined into it, unless one of
 *   them, or it, may not change, in which case they are left as they are;
 * - a log this connection imported for other work holds the session already when it holds all of the session's time
 *   and the session's own slots, as this connection imported them: imports made before time was kept per person and
 *   task stored touching tasks as one log, and the session is mapped to that log. A log of other work that holds
 *   less, or not the session's slots (another task's log, stored by this import over the same time), holds nothing
 *   of it;
 * - a Hubstaff log of the same work over the session's time that this connection did not import is never changed;
 * - a log on an approved or billed timesheet, or one a person changed after its import, is never changed: over the
 *   session's time it stops the session, whatever its work (the session would add time to an approved week, or over a
 *   person's change), and next to it the session is stored beside it;
 * - otherwise the imported logs of the same work over and next to the session grow into one log over all of them.
 *
 * @param session The session's time.
 * @param stored The person's Hubstaff logs over or next to that time.
 */
export function planExtension(
	session: { readonly startedAt: Date; readonly stoppedAt: Date },
	stored: readonly IHubstaffStoredLog[]
): HubstaffSessionPlan {
	const start = session.startedAt.getTime();
	const stop = session.stoppedAt.getTime();
	const overlaps = (log: IHubstaffStoredLog) => log.startedAt.getTime() < stop && log.stoppedAt.getTime() > start;
	const touches = (log: IHubstaffStoredLog) => log.startedAt.getTime() <= stop && log.stoppedAt.getTime() >= start;
	const holds = (log: IHubstaffStoredLog) => log.startedAt.getTime() <= start && log.stoppedAt.getTime() >= stop;
	const byStart = (a: IHubstaffStoredLog, b: IHubstaffStoredLog) =>
		a.startedAt.getTime() - b.startedAt.getTime() || a.id.localeCompare(b.id);

	const sorted = [...stored].sort(byStart);
	const sameWork = sorted.filter((log) => log.sameWork && touches(log));
	const mine = sameWork.filter((log) => log.importedHere);
	const holding = mine.find(holds);
	if (holding) {
		const under = mine.filter(
			(log) =>
				log.id !== holding.id &&
				log.startedAt.getTime() < holding.stoppedAt.getTime() &&
				log.stoppedAt.getTime() > holding.startedAt.getTime()
		);
		const finishes = under.length > 0 && [holding, ...under].every((log) => !log.locked && !log.edited);
		if (!finishes) {
			return { kind: 'covered', log: holding };
		}
		return {
			kind: 'merge',
			keep: holding,
			remove: under,
			startedAt: new Date(Math.min(...[holding, ...under].map((log) => log.startedAt.getTime()))),
			stoppedAt: new Date(Math.max(...[holding, ...under].map((log) => log.stoppedAt.getTime())))
		};
	}
	const combined = sorted.find((log) => log.importedHere && !log.sameWork && holds(log) && log.holdsSessionSlots);
	if (combined) {
		return { kind: 'covered', log: combined };
	}

	const foreign = sameWork.filter((log) => !log.importedHere && overlaps(log));
	if (foreign.length) {
		return { kind: 'skip', reason: HubstaffSessionIssue.NOT_IMPORTED_HERE, logs: foreign };
	}
	// Of any work: storing the session beside a log of other work changes none of that log, but would still add time to
	// an approved week, or over a person's change
	const locked = sorted.filter((log) => log.locked && overlaps(log));
	if (locked.length) {
		return { kind: 'skip', reason: HubstaffSessionIssue.LOCKED, logs: locked };
	}
	const edited = sorted.filter((log) => log.edited && overlaps(log));
	if (edited.length) {
		return { kind: 'skip', reason: HubstaffSessionIssue.EDITED, logs: edited };
	}

	// A locked or edited log only next to the session keeps its time; the session is stored beside it
	const growing = mine.filter((log) => !log.locked && !log.edited);
	if (!growing.length) {
		return { kind: 'create' };
	}
	const startedAt = new Date(Math.min(start, ...growing.map((log) => log.startedAt.getTime())));
	const stoppedAt = new Date(Math.max(stop, ...growing.map((log) => log.stoppedAt.getTime())));
	const [keep, ...remove] = growing;
	return remove.length
		? { kind: 'merge', keep, remove, startedAt, stoppedAt }
		: { kind: 'extend', log: keep, startedAt, stoppedAt };
}
