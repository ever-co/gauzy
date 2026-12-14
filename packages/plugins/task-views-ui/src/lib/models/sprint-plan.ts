import { currentSprint, SprintLike } from './current-sprint';

/** [GARD] A sprint as the plan of the next one reads it: open unless completed or switched off. */
export interface PlannableSprint extends SprintLike {
	status?: string | null;
	isActive?: boolean | null;
	goal?: string | null;
}

/** The new sprint's values, as the "New sprint" dialog proposes and answers them. */
export interface SprintPlan {
	name: string;
	startDate: Date;
	endDate: Date;
	goal: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether a sprint is still open: not completed by its status, nor switched off by the old "Complete" button. */
export function isOpenSprint(sprint: PlannableSprint): boolean {
	return sprint.status !== 'completed' && sprint.isActive !== false;
}

/**
 * The sprint a new one closes: of the open sprints, the one running now (by dates, as the board opens on it). One
 * sprint runs at a time, so there is at most one; of older data with more, the board's current one.
 */
export function sprintToClose<T extends PlannableSprint>(sprints: readonly T[], now = Date.now()): T | null {
	return currentSprint(sprints.filter(isOpenSprint), now);
}

/** The number in a sprint's name ("Sprint 51 (14–18.12)" → 51), or null. */
export function sprintNumber(name: string | null | undefined): number | null {
	const match = /(\d+)/.exec(String(name ?? '').replace(/\(.*\)/g, ''));
	return match ? Number(match[1]) : null;
}

/** The days of a sprint, short: "21–25.12" in one month, "29.12–2.01" across two. */
export function sprintRange(start: Date, end: Date): string {
	const month = (date: Date) => String(date.getMonth() + 1).padStart(2, '0');
	return start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()
		? `${start.getDate()}–${end.getDate()}.${month(end)}`
		: `${start.getDate()}.${month(start)}–${end.getDate()}.${month(end)}`;
}

/** The first Monday after the given day (the day itself never: a sprint ending on a Monday is followed a week on). */
function mondayAfter(day: Date): Date {
	const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
	while (next.getDay() !== 1) next.setDate(next.getDate() + 1);
	return next;
}

/**
 * The week the next sprint takes: Monday to Friday, after the sprint it closes ends (with none, this week's Monday
 * when today is one, else the next Monday). It ends at the last moment of Friday, as the sprints kept so far do.
 */
export function nextSprintWeek(closing: PlannableSprint | null, today = new Date()): { startDate: Date; endDate: Date } {
	const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
	const startDate = closing?.endDate
		? mondayAfter(new Date(closing.endDate))
		: midnight.getDay() === 1
			? midnight
			: mondayAfter(midnight);
	const endDate = new Date(startDate.getTime() + 4 * DAY_MS);
	endDate.setHours(23, 59, 59, 999);
	return { startDate, endDate };
}

/** The name of a sprint: its number and its days, as the office names them ("Sprint 52 (21–25.12)"). */
export function sprintName(number: number, startDate: Date, endDate: Date): string {
	return `Sprint ${number} (${sprintRange(startDate, endDate)})`;
}

/** The next sprint the dialog proposes: the week after the one it closes, numbered on from it. */
export function planNextSprint(closing: PlannableSprint | null, today = new Date()): SprintPlan {
	const { startDate, endDate } = nextSprintWeek(closing, today);
	const number = (sprintNumber(closing?.name) ?? 0) + 1;
	return { name: sprintName(number, startDate, endDate), startDate, endDate, goal: '' };
}

/** A date as an `<input type="date">` holds it (yyyy-mm-dd, the local day). */
export function toDateInput(date: Date | string | null | undefined): string {
	if (!date) return '';
	const day = new Date(date);
	if (isNaN(day.getTime())) return '';
	return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

/** The local day an `<input type="date">` names; the end of that day for a sprint's last day. */
export function fromDateInput(value: string, endOfDay = false): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
	if (!match) return null;
	const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	if (endOfDay) day.setHours(23, 59, 59, 999);
	return day;
}

/** Hours, rounded to one decimal, with a decimal comma ("12,5"). */
export function hoursOf(seconds: number): string {
	return String(Math.round(((seconds || 0) / 3600) * 10) / 10).replace('.', ',');
}
