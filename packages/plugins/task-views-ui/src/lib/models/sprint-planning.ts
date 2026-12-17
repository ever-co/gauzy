import { ITask } from '@gauzy/contracts';
import { currentSprint, datedSprints } from './current-sprint';
import { isOpenSprint, nextSprintWeek, PlannableSprint } from './sprint-plan';

/**
 * [GARD] Tasks → Planowane zadania: the tasks out of any sprint (the backlog, „Nieprzypisane”) beside the sprints still
 * to be worked, for a task to be dragged into a sprint and a person onto a task. What the page shows is decided here.
 */

/** The id of the backlog column: the board's column of the tasks without a sprint. */
export const BACKLOG_COLUMN = '';

/** The id of the narrow column that stands for the next sprint before there is one. */
export const NEXT_SPRINT_COLUMN = 'next-sprint';

/** How many backlog tasks one read asks for: the newest first. */
export const BACKLOG_PAGE = 50;

/** The most pages of the backlog shown at once (the organization keeps thousands of tasks out of any sprint). */
export const BACKLOG_PAGES_MAX = 10;

/** The hours of a person's working day: a sprint's capacity is its working days times this. */
export const HOURS_PER_DAY = 8;

/** The filters above the board: one project (or every one), one person (or everyone) and the words searched for. */
export interface PlanningFilters {
	projectId: string | null;
	employeeId: string | null;
	term: string;
}

/** The sprints that are columns of the board. */
export interface PlanningSprints<T> {
	/** The sprint running today (by its dates), when it is still open: the first sprint column. */
	current: T | null;
	/** Every open sprint, earliest first: the sprint columns (the current one among them). */
	columns: T[];
}

/**
 * The sprint columns: every sprint not completed, by its dates; the one running today is marked current. A sprint
 * completed by hand is history and not planned in, even when its dates have not passed.
 */
export function planningSprints<T extends PlannableSprint>(sprints: readonly T[], now = Date.now()): PlanningSprints<T> {
	const open = datedSprints(sprints).filter(isOpenSprint);
	const running = currentSprint(open, now);
	return { current: running, columns: open };
}

const at = (value: string | Date | null | undefined): number | null => {
	if (!value) return null;
	const time = new Date(value).getTime();
	return Number.isNaN(time) ? null : time;
};

/**
 * The sprint a new one is planned after: the open sprint ending last (the running one, or the last one planned
 * ahead); with none open, the last sprint of all. Null when there is no sprint.
 */
export function sprintToFollow<T extends PlannableSprint>(sprints: readonly T[]): T | null {
	const byEnd = (list: readonly T[]) =>
		[...list].filter((sprint) => at(sprint.endDate) !== null).sort((a, b) => at(a.endDate)! - at(b.endDate)!);
	const open = byEnd(sprints.filter(isOpenSprint));
	if (open.length) return open[open.length - 1];
	const all = byEnd(sprints);
	return all[all.length - 1] ?? null;
}

/**
 * The open sprint whose days the given ones overlap (both ends counted), as the server refuses it; an open sprint
 * without dates overlaps everything. Null when the days are free.
 */
export function overlappingSprint<T extends PlannableSprint>(
	sprints: readonly T[],
	days: { startDate: Date | string; endDate: Date | string }
): T | null {
	const start = at(days.startDate);
	const end = at(days.endDate);
	return (
		sprints.filter(isOpenSprint).find((sprint) => {
			const otherStart = at(sprint.startDate);
			const otherEnd = at(sprint.endDate);
			if (start === null || end === null || otherStart === null || otherEnd === null) return true;
			return start <= otherEnd && otherStart <= end;
		}) ?? null
	);
}

/**
 * Whether a new sprint may be planned: one sprint runs at a time, and the next ones are planned ahead in their own
 * days. The new sprint takes the working week after {@link sprintToFollow}, so it may be planned when that week
 * overlaps no open sprint.
 */
export function canStartSprint(sprints: readonly PlannableSprint[], today = new Date()): boolean {
	return !overlappingSprint(sprints, nextSprintWeek(sprintToFollow(sprints), today));
}

/**
 * The status a new sprint is saved with: active when its days have begun and no other sprint is active (only one
 * runs at a time), else upcoming — planned ahead.
 */
export function newSprintStatus(
	sprints: readonly PlannableSprint[],
	startDate: Date,
	now = Date.now()
): 'active' | 'upcoming' {
	const running = sprints.some((sprint) => isOpenSprint(sprint) && sprint.status === 'active');
	return startDate.getTime() <= now && !running ? 'active' : 'upcoming';
}

/** Whether the backlog may be read further than its first page: only for one project or some words searched. */
export function backlogNarrowed(filters: Pick<PlanningFilters, 'projectId' | 'term'>): boolean {
	return !!filters.projectId || !!filters.term.trim();
}

/** Whether "Pokaż więcej" is offered: the backlog is narrowed, more tasks are in it, and the most pages are not read. */
export function canShowMore(
	filters: Pick<PlanningFilters, 'projectId' | 'term'>,
	pages: number,
	read: number,
	total: number
): boolean {
	return backlogNarrowed(filters) && pages < BACKLOG_PAGES_MAX && read < total;
}

const lower = (text: unknown) => String(text ?? '').toLocaleLowerCase('pl');

/** The task's reference as the cards show it (KRO-844), for the search. */
function referenceText(task: Pick<ITask, 'prefix' | 'number'>): string {
	if (task.number == null) return '';
	return task.prefix ? `${task.prefix}-${task.number}` : `#${task.number}`;
}

/** The tasks the filters leave: of the project picked, with the person picked on them, and holding the words. */
export function filterPlanningTasks<T extends ITask>(tasks: readonly T[], filters: PlanningFilters): T[] {
	const term = lower(filters.term.trim());
	return tasks.filter((task) => {
		if (filters.projectId && String(task.projectId ?? task.project?.id ?? '') !== filters.projectId) return false;
		if (filters.employeeId && !(task.members ?? []).some((member) => String(member.id) === filters.employeeId))
			return false;
		if (term && !lower(`${referenceText(task)} ${task.title ?? ''}`).includes(term)) return false;
		return true;
	});
}

/** The working days (Monday to Friday) of a sprint, its first and last days counted; 0 without dates. */
export function workingDays(sprint: Pick<PlannableSprint, 'startDate' | 'endDate'> | null | undefined): number {
	if (!sprint?.startDate || !sprint?.endDate) return 0;
	const start = new Date(sprint.startDate);
	const end = new Date(sprint.endDate);
	if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) return 0;
	const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
	const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
	let days = 0;
	while (day <= last) {
		const weekday = day.getDay();
		if (weekday !== 0 && weekday !== 6) days++;
		day.setDate(day.getDate() + 1);
	}
	return days;
}

/** A person's hours in a sprint: its working days times {@link HOURS_PER_DAY}. */
export function personCapacityHours(sprint: Pick<PlannableSprint, 'startDate' | 'endDate'> | null | undefined): number {
	return workingDays(sprint) * HOURS_PER_DAY;
}

/** The estimate of a task in hours (the platform keeps seconds); 0 without one. */
export function estimateHours(task: Pick<ITask, 'estimate'>): number {
	const seconds = Number(task.estimate);
	return seconds > 0 ? seconds / 3600 : 0;
}

/**
 * The hours planned for each person in the tasks given (a sprint's): the whole estimate of each task they are on (a
 * task shared by two counts for both, as both work on it).
 */
export function loadByPerson(tasks: readonly ITask[]): Map<string, number> {
	const load = new Map<string, number>();
	for (const task of tasks) {
		const hours = estimateHours(task);
		for (const member of task.members ?? []) {
			const id = String(member.id);
			load.set(id, (load.get(id) ?? 0) + hours);
		}
	}
	return load;
}

/** A sprint column's figures: tasks, planned hours, the team's hours, and how many tasks have no one on them. */
export interface SprintColumnFacts {
	count: number;
	plannedHours: number;
	capacityHours: number;
	unassigned: number;
	over: boolean;
}

/** The figures of a sprint column, the team being the people given. */
export function sprintColumnFacts(
	tasks: readonly ITask[],
	sprint: Pick<PlannableSprint, 'startDate' | 'endDate'>,
	teamSize: number
): SprintColumnFacts {
	const plannedHours = tasks.reduce((sum, task) => sum + estimateHours(task), 0);
	const capacityHours = personCapacityHours(sprint) * Math.max(0, teamSize);
	return {
		count: tasks.length,
		plannedHours,
		capacityHours,
		unassigned: tasks.filter((task) => !(task.members ?? []).length).length,
		over: capacityHours > 0 && plannedHours > capacityHours
	};
}

/** Hours with one decimal at most and a decimal comma ("12,5"). */
export function hoursText(hours: number): string {
	return String(Math.round((hours || 0) * 10) / 10).replace('.', ',');
}

/** The share of the capacity used, 0 to 100 (100 past it). */
export function loadPercent(hours: number, capacity: number): number {
	if (!capacity) return hours > 0 ? 100 : 0;
	return Math.min(100, Math.round((hours / capacity) * 100));
}

/**
 * Whether a sprint column is drawn narrow: a sprint after the current one with no task in it yet (it widens once a
 * task is added), and the placeholder of the next sprint.
 */
export function isNarrowColumn(columnId: string, currentId: string | null, cardCount: number): boolean {
	if (columnId === NEXT_SPRINT_COLUMN) return true;
	if (columnId === BACKLOG_COLUMN || columnId === currentId) return false;
	return cardCount === 0;
}

/** Whether the person is on the task already. */
export function isOnTask(task: Pick<ITask, 'members'> | null | undefined, employeeId: string): boolean {
	return (task?.members ?? []).some((member) => String(member.id) === employeeId);
}

/**
 * Whether a person is an AI agent (an account named Claude or AI): the team strip marks it. Only a real employee of
 * the organization is listed; none is made up.
 */
export function isAiPerson(name: string | null | undefined): boolean {
	return /\bclaude\b|^ai\b|\(ai\)/i.test(String(name ?? '').trim());
}

/** Whether a task counts as done, by its status text (the backlog leaves those out). */
export function isFinishedTask(task: Pick<ITask, 'status' | 'taskStatus'>): boolean {
	const value = lower(task.taskStatus?.value ?? task.status ?? '');
	return value === 'done' || value === 'completed' || value === 'cancelled' || value === 'closed';
}
