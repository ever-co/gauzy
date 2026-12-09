import {
	IRecurrencePeriod,
	IRecurrenceRule,
	RECURRENCE_LAST_DAY_OF_MONTH,
	RecurrenceFrequency
} from '@gauzy/contracts';

/**
 * The rules of a recurrence, on calendar days (`YYYY-MM-DD`) of the organization's time zone. A day is not an
 * instant: the same key means the same day in every zone, and a caller reads "today" in the organization's own.
 *
 * Occurrence `n` is counted from `startOn` each time, never from the occurrence before it, so a monthly
 * recurrence started on the 31st falls on the 28th, 29th, 30th or 31st its month has and never drifts.
 */

const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MONTHS_PER_YEAR = 12;

const DAYS_PER_STEP: Readonly<Partial<Record<RecurrenceFrequency, number>>> = {
	[RecurrenceFrequency.DAILY]: 1,
	[RecurrenceFrequency.WEEKLY]: 7
};

const MONTHS_PER_STEP: Readonly<Partial<Record<RecurrenceFrequency, number>>> = {
	[RecurrenceFrequency.MONTHLY]: 1,
	[RecurrenceFrequency.QUARTERLY]: 3,
	[RecurrenceFrequency.HALF_YEARLY]: 6,
	[RecurrenceFrequency.YEARLY]: 12
};

/** Whether an optional member of a rule was stated. */
function isStated<T>(value: T | null | undefined): value is T {
	return value !== undefined && value !== null;
}

/** The day key's midnight in UTC, in milliseconds; NaN for a text that is not a day key. */
function utcOf(dayKey: string): number {
	const match = DAY_KEY_PATTERN.exec(dayKey ?? '');
	if (!match) {
		return Number.NaN;
	}
	return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** The day key of a UTC midnight. */
function dayKeyOfUtc(utc: number): string {
	return new Date(utc).toISOString().slice(0, 10);
}

/** Whether a text is a day that exists, `YYYY-MM-DD` (2026-02-30 is not one). */
export function isRealDay(dayKey: unknown): dayKey is string {
	if (typeof dayKey !== 'string') {
		return false;
	}
	const utc = utcOf(dayKey);
	return Number.isFinite(utc) && dayKeyOfUtc(utc) === dayKey;
}

/** The day `days` after a day (before it, for a negative count). */
export function addDaysToDay(dayKey: string, days: number): string {
	return dayKeyOfUtc(utcOf(dayKey) + days * MS_PER_DAY);
}

/** How many days the second day comes after the first (negative when it comes before). */
export function daysBetween(fromDay: string, toDay: string): number {
	return Math.round((utcOf(toDay) - utcOf(fromDay)) / MS_PER_DAY);
}

/** The number of days of a month; `monthIndex` counts from 0 and may run past December. */
function daysInMonth(year: number, monthIndex: number): number {
	return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** A day of the month `months` months after the month of `dayKey`, chosen by `dayOf(daysInThatMonth)`. */
function dayOfShiftedMonth(dayKey: string, months: number, dayOf: (monthLength: number) => number): string {
	const [year, month] = dayKey.split('-').map(Number);
	const monthIndex = year * MONTHS_PER_YEAR + (month - 1) + months;
	const targetYear = Math.floor(monthIndex / MONTHS_PER_YEAR);
	const targetMonth = monthIndex % MONTHS_PER_YEAR;
	const monthLength = daysInMonth(targetYear, targetMonth);
	return dayKeyOfUtc(Date.UTC(targetYear, targetMonth, dayOf(monthLength)));
}

/**
 * The same day `months` months later, or the last day of that month when it has fewer days: 2026-01-31 plus one month
 * is 2026-02-28.
 */
export function addMonthsToDay(dayKey: string, months: number): string {
	const day = Number(dayKey.split('-')[2]);
	return dayOfShiftedMonth(dayKey, months, (monthLength) => Math.min(day, monthLength));
}

/** What is wrong with a rule, or `null` when every occurrence of it can be counted. */
export function recurrenceRuleProblem(rule: IRecurrenceRule): string | null {
	const isKnownFrequency = Object.values(RecurrenceFrequency).includes(rule?.frequency);
	if (!isKnownFrequency) {
		return `Unknown frequency: ${String(rule?.frequency)}.`;
	}
	if (!isRealDay(rule.startOn)) {
		return `The start day is not a day: ${String(rule.startOn)}.`;
	}
	const interval = rule.interval ?? 1;
	if (!Number.isSafeInteger(interval) || interval < 1) {
		return `The interval is a whole number from 1: ${String(rule.interval)}.`;
	}
	const dayOfMonth = rule.dayOfMonth;
	if (isStated(dayOfMonth)) {
		const isWholeNumber = Number.isInteger(dayOfMonth);
		const isInMonthRange = dayOfMonth >= 1 && dayOfMonth <= 31;
		const isMonthDay = isWholeNumber && isInMonthRange;
		const isLastDay = dayOfMonth === RECURRENCE_LAST_DAY_OF_MONTH;
		if (!isMonthDay && !isLastDay) {
			return `The day of the month is 1 to 31, or -1 for the last day: ${String(dayOfMonth)}.`;
		}
	}
	const endOn = rule.endOn;
	if (isStated(endOn) && !isRealDay(endOn)) {
		return `The end day is not a day: ${String(endOn)}.`;
	}
	const maxOccurrences = rule.maxOccurrences;
	if (isStated(maxOccurrences)) {
		const isCount = Number.isSafeInteger(maxOccurrences) && maxOccurrences >= 0;
		if (!isCount) {
			return `The number of occurrences is a whole number from 0: ${String(maxOccurrences)}.`;
		}
	}
	return null;
}

function assertRule(rule: IRecurrenceRule): void {
	const problem = recurrenceRuleProblem(rule);
	if (problem) {
		throw new RangeError(problem);
	}
}

/** The day of the month a month-based rule lands on, in a month of `monthLength` days. */
function ruleDayIn(rule: IRecurrenceRule, monthLength: number): number {
	const dayOfMonth = rule.dayOfMonth;
	if (dayOfMonth === RECURRENCE_LAST_DAY_OF_MONTH) {
		return monthLength;
	}
	if (!isStated(dayOfMonth)) {
		return Math.min(Number(rule.startOn.split('-')[2]), monthLength);
	}
	return Math.min(dayOfMonth, monthLength);
}

/** The `k`-th step of the rule counted from the month of `startOn`, ignoring its start, end and count. */
function stepDay(rule: IRecurrenceRule, k: number): string {
	const interval = rule.interval ?? 1;
	const daysPerStep = DAYS_PER_STEP[rule.frequency];
	if (daysPerStep !== undefined) {
		return addDaysToDay(rule.startOn, k * interval * daysPerStep);
	}
	const months = k * interval * MONTHS_PER_STEP[rule.frequency];
	return dayOfShiftedMonth(rule.startOn, months, (monthLength) => ruleDayIn(rule, monthLength));
}

/**
 * How many steps come before the first occurrence: one when the rule's day of the month falls before `startOn` in
 * the month of `startOn`, so the first occurrence is in the next step.
 */
function leadingSteps(rule: IRecurrenceRule): number {
	if (stepDay(rule, 0) < rule.startOn) {
		return 1;
	}
	return 0;
}

/** The day of occurrence `index`, ignoring the rule's end day and count. */
function unboundedOccurrence(rule: IRecurrenceRule, index: number): string {
	return stepDay(rule, index + leadingSteps(rule));
}

/** Whether occurrence `index` on `day` is within the rule's count and end day. */
function isWithinLimits(rule: IRecurrenceRule, index: number, day: string): boolean {
	const maxOccurrences = rule.maxOccurrences;
	const isPastCount = isStated(maxOccurrences) && index >= maxOccurrences;
	const endOn = rule.endOn;
	const isPastEnd = isStated(endOn) && day > endOn;
	return !isPastCount && !isPastEnd;
}

/**
 * The day of occurrence `index` (0 for the first), or `null` when the rule's end day or count is reached before it.
 *
 * @throws RangeError when the rule cannot be counted (see {@link recurrenceRuleProblem}).
 */
export function occurrenceAt(rule: IRecurrenceRule, index: number): string | null {
	assertRule(rule);
	if (index < 0) {
		return null;
	}
	const day = unboundedOccurrence(rule, index);
	if (!isWithinLimits(rule, index, day)) {
		return null;
	}
	return day;
}

/**
 * The rank of the last occurrence on or before `day`, ignoring the rule's end day and count; -1 when the first
 * occurrence is still ahead.
 *
 * @throws RangeError when the rule cannot be counted.
 */
export function lastOccurrenceIndexOnOrBefore(rule: IRecurrenceRule, day: string): number {
	assertRule(rule);
	const first = unboundedOccurrence(rule, 0);
	if (day < first) {
		return -1;
	}
	const interval = rule.interval ?? 1;
	const daysPerStep = DAYS_PER_STEP[rule.frequency];
	if (daysPerStep !== undefined) {
		return Math.floor(daysBetween(first, day) / (interval * daysPerStep));
	}
	const [firstYear, firstMonth] = first.split('-').map(Number);
	const [year, month] = day.split('-').map(Number);
	const elapsedMonths = (year - firstYear) * MONTHS_PER_YEAR + (month - firstMonth);
	let index = Math.floor(elapsedMonths / (interval * MONTHS_PER_STEP[rule.frequency]));
	// The estimate counts months, not days: within its month the occurrence may still be ahead.
	while (index > 0 && unboundedOccurrence(rule, index) > day) {
		index -= 1;
	}
	while (unboundedOccurrence(rule, index + 1) <= day) {
		index += 1;
	}
	return index;
}

/**
 * The occurrences from `fromDay` to `toDay`, both included, within the rule's end day and count.
 *
 * @throws RangeError when the rule cannot be counted.
 */
export function occurrencesBetween(rule: IRecurrenceRule, fromDay: string, toDay: string): string[] {
	const days: string[] = [];
	let index = Math.max(lastOccurrenceIndexOnOrBefore(rule, addDaysToDay(fromDay, -1)) + 1, 0);
	let day = occurrenceAt(rule, index);
	while (day !== null && day <= toDay) {
		days.push(day);
		index += 1;
		day = occurrenceAt(rule, index);
	}
	return days;
}

/**
 * The next `count` occurrences after `afterDay`, within the rule's end day and count: what a preview shows.
 *
 * @throws RangeError when the rule cannot be counted.
 */
export function nextOccurrences(rule: IRecurrenceRule, afterDay: string, count: number): string[] {
	const days: string[] = [];
	let index = Math.max(lastOccurrenceIndexOnOrBefore(rule, afterDay) + 1, 0);
	while (days.length < count) {
		const day = occurrenceAt(rule, index);
		if (day === null) {
			break;
		}
		days.push(day);
		index += 1;
	}
	return days;
}

/**
 * The period that starts on occurrence `index`: to the day before the next occurrence, which is its run day. The end
 * day and count of the rule bound occurrences, not periods: the last period still ends where the next step would
 * have started.
 *
 * @throws RangeError when the rule cannot be counted.
 */
export function recurrencePeriodAt(rule: IRecurrenceRule, index: number): IRecurrencePeriod {
	assertRule(rule);
	const startDay = unboundedOccurrence(rule, index);
	const runDay = unboundedOccurrence(rule, index + 1);
	return { index, startDay, endDay: addDaysToDay(runDay, -1), runDay };
}
