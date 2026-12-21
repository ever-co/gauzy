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
