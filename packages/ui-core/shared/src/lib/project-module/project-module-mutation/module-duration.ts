const DAY_MS = 86_400_000;

/**
 * A date's calendar day, as the UTC midnight of that day, whichever form it arrives in:
 * - an instant at UTC midnight — a date-only value (`2027-02-03`) as the server may keep it, or its
 *   `…T00:00:00.000Z` form: the day it names. Read in local time, west of Greenwich, it would fall on the day before;
 * - any other instant, such as the date picker's local midnight: its day in local time.
 *
 * So the two ends of a module land on the same day for the same calendar date, whichever form each one has.
 *
 * @returns `null` for no date, or one that cannot be read.
 */
export function calendarDayOf(value: unknown): number | null {
	if (value === null || value === undefined || value === '') return null;
	const date = value instanceof Date ? value : new Date(value as string | number);
	const time = date.getTime();
	if (isNaN(time)) return null;
	if (time % DAY_MS === 0) return time;
	return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * How many days a module runs, its first and last days counted: a module starting and ending the same day runs 1.
 *
 * @returns `null` until both dates are set, or when the end comes before the start.
 */
export function moduleDurationDaysOf(startDate: unknown, endDate: unknown): number | null {
	const start = calendarDayOf(startDate);
	const end = calendarDayOf(endDate);
	if (start === null || end === null || end < start) return null;
	return Math.round((end - start) / DAY_MS) + 1;
}
