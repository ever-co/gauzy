import { ID, IOrganizationSprint, ITask, TaskStatusEnum } from '@gauzy/contracts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Statuses that end a task even when its status record does not say `isDone` (older data, imports). */
const FINISHED_STATUSES = new Set<string>([TaskStatusEnum.DONE, TaskStatusEnum.COMPLETED, TaskStatusEnum.CANCELLED]);

/**
 * Whether a task counts as finished when its sprint is completed: its status record says done, or its
 * status name is one of done, completed or cancelled. Unfinished tasks roll over, as in Hubstaff Tasks.
 */
export function isTaskFinished(task: Pick<ITask, 'status' | 'taskStatus'>): boolean {
	if (task.taskStatus?.isDone) return true;
	const status = (task.status || task.taskStatus?.name || '').toString().trim().toLowerCase();
	return FINISHED_STATUSES.has(status);
}

/**
 * The name of the sprint after this one: a trailing number goes up by one ("Sprint 50" → "Sprint 51"),
 * otherwise " 2" is added ("Release" → "Release 2").
 */
export function nextSprintName(name: string): string {
	const trimmed = (name || '').trim();
	const match = /^(.*?)(\d+)\s*$/.exec(trimmed);
	if (match) {
		const [, prefix, digits] = match;
		const next = String(Number(digits) + 1).padStart(digits.length, '0');
		return `${prefix}${next}`;
	}
	return trimmed ? `${trimmed} 2` : 'Sprint 2';
}

/**
 * The dates of the sprint after this one: it starts the day after this one ends (or `length` days after it
 * started) and lasts as many days as this one.
 */
export function nextSprintDates(
	sprint: Partial<Pick<IOrganizationSprint, 'startDate' | 'endDate' | 'length'>>,
	now: Date = new Date()
): { startDate: Date; endDate: Date; length: number } {
	const length = sprint.length && sprint.length > 0 ? sprint.length : 7;
	let start: Date;
	if (sprint.endDate) {
		start = new Date(new Date(sprint.endDate).getTime() + DAY_MS);
	} else if (sprint.startDate) {
		start = new Date(new Date(sprint.startDate).getTime() + length * DAY_MS);
	} else {
		start = now;
	}
	const end = new Date(start.getTime() + (length - 1) * DAY_MS);
	return { startDate: start, endDate: end, length };
}

/**
 * The organization's sprint that follows `current`: not completed (by status or, as the old button left it, by
 * `isActive` off), starting after `current` starts (or, when
 * dates are missing, any other not-completed sprint), the earliest first.
 */
export function pickNextSprint<T extends Pick<IOrganizationSprint, 'id' | 'startDate' | 'status' | 'isActive'>>(
	current: Pick<IOrganizationSprint, 'id' | 'startDate'>,
	sprints: T[]
): T | null {
	const currentStart = current.startDate ? new Date(current.startDate).getTime() : null;
	const candidates = sprints.filter((sprint) => {
		if (sprint.id === current.id) return false;
		// The old "Complete sprint" button only turned `isActive` off, so such a sprint is completed too.
		if (sprint.status === 'completed' || sprint.isActive === false) return false;
		if (currentStart === null || !sprint.startDate) return true;
		return new Date(sprint.startDate).getTime() > currentStart;
	});
	const startOf = (sprint: T) => (sprint.startDate ? new Date(sprint.startDate).getTime() : Number.MAX_SAFE_INTEGER);
	candidates.sort((a, b) => startOf(a) - startOf(b));
	return candidates[0] ?? null;
}

/**
 * [GARD] Whether a sprint is still open: not completed, by its status or, as the old "Complete sprint" button left
 * it, by `isActive` off.
 */
export function isSprintOpen(sprint: Pick<IOrganizationSprint, 'status' | 'isActive'>): boolean {
	return sprint.status !== 'completed' && sprint.isActive !== false;
}

/**
 * [GARD] One sprint runs at a time in the organization (it holds the tasks of every project): the open sprint among
 * `sprints`, other than `except`, that keeps a new one from starting; null when there is none.
 */
export function blockingOpenSprint<T extends Pick<IOrganizationSprint, 'id' | 'status' | 'isActive'>>(
	sprints: readonly T[],
	except?: ID | null
): T | null {
	return sprints.find((sprint) => sprint.id !== except && isSprintOpen(sprint)) ?? null;
}

/**
 * [GARD] The seconds of the time entries that fall within the sprint's dates (an entry crossing an edge counts only
 * its part inside; a running entry counts up to `now`). Without dates every entry counts whole.
 */
export function workedSecondsWithin(
	logs: ReadonlyArray<{ startedAt?: Date | string | null; stoppedAt?: Date | string | null }>,
	startDate?: Date | string | null,
	endDate?: Date | string | null,
	now: Date = new Date()
): number {
	const from = startDate ? new Date(startDate).getTime() : Number.NEGATIVE_INFINITY;
	const to = endDate ? new Date(endDate).getTime() : Number.POSITIVE_INFINITY;
	let total = 0;
	for (const log of logs) {
		if (!log.startedAt) continue;
		const start = Math.max(new Date(log.startedAt).getTime(), from);
		const stop = Math.min(log.stoppedAt ? new Date(log.stoppedAt).getTime() : now.getTime(), to);
		if (Number.isFinite(start) && Number.isFinite(stop) && stop > start) total += stop - start;
	}
	return Math.round(total / 1000);
}
