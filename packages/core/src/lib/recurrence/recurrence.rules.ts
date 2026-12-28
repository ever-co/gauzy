import {
	IRecurrencePeriod,
	IRecurrenceRule,
	RECURRENCE_LAST_DAY_OF_MONTH,
	RecurrenceFrequency
} from '@gauzy/contracts';
import {
	ICalendarMonth,
	listedWeekdayIndexUpTo,
	listedWeekdayOffset,
	mayMissWeekdayOfMonth,
	weekdayOfMonthIn,
	weekdayOfUtc,
	weekdayRuleProblem
} from './recurrence-weekday.rules';

/**
 * The rules of a recurrence, on calendar days (`YYYY-MM-DD`) of the organization's time zone. A day is not an
 * instant: the same key means the same day in every zone, and a caller reads "today" in the organization's own.
 *
 * Occurrence `n` is counted from `startOn` each time, never from the occurrence before it, so a monthly
 * recurrence started on the 31st falls on the 28th, 29th, 30th or 31st its month has and never drifts.
 *
 * A skipped day (`skipDates`) keeps its rank, so it counts towards `maxOccurrences`: the lists leave it out,
 * the functions that answer one rank or one period do not look at it.
 *
 * Every rule ends with the year 9999, the last one a day key can name, however long its steps are.
 */

const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MONTHS_PER_YEAR = 12;

/** Every month has at least this many days, so a day of the month up to it is never missing. */
const SHORTEST_MONTH_DAYS = 28;

/** The midnight of the first day a rule can name. */
const FIRST_UTC = Date.UTC(100, 0, 1);

/** The last year a day key can name, and the midnight of its last day. */
const LAST_YEAR = 9999;
const LAST_UTC = Date.UTC(LAST_YEAR, MONTHS_PER_YEAR - 1, 31);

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

/**
 * The midnight of a day in UTC, in milliseconds. `Date.UTC` reads a year below 100 as one of the 1900s, and the day
 * before the first one a rule can name is in the year 99.
 */
function utcOfDay(year: number, monthIndex: number, day: number): number {
	return new Date(0).setUTCFullYear(year, monthIndex, day);
}

/** The day key's midnight in UTC, in milliseconds; NaN for a text that is not a day key. */
function utcOf(dayKey: string): number {
	const match = DAY_KEY_PATTERN.exec(dayKey ?? '');
	if (!match) {
		return Number.NaN;
	}
	return utcOfDay(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** The day key of a UTC midnight. */
function dayKeyOfUtc(utc: number): string {
	return new Date(utc).toISOString().slice(0, 10);
}

/** Whether a text is a day that exists, `YYYY-MM-DD` (2026-02-30 is not one), of the years 100 to 9999. */
export function isRealDay(dayKey: unknown): dayKey is string {
	if (typeof dayKey !== 'string') {
		return false;
	}
	const utc = utcOf(dayKey);
	return utc >= FIRST_UTC && dayKeyOfUtc(utc) === dayKey;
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
	return new Date(utcOfDay(year, monthIndex + 1, 0)).getUTCDate();
}

/** The month `months` months after the month of `dayKey`. */
function monthAfter(dayKey: string, months: number): ICalendarMonth {
	const [startYear, startMonth] = dayKey.split('-').map(Number);
	const monthCount = startYear * MONTHS_PER_YEAR + (startMonth - 1) + months;
	const year = Math.floor(monthCount / MONTHS_PER_YEAR);
	const monthIndex = monthCount % MONTHS_PER_YEAR;
	return { year, monthIndex, length: daysInMonth(year, monthIndex) };
}

/** The day key of a day of a month. */
function dayKeyIn(month: ICalendarMonth, day: number): string {
	return dayKeyOfUtc(utcOfDay(month.year, month.monthIndex, day));
}

/** The number of a day in its month. */
function dayOfMonthOf(dayKey: string): number {
	return Number(dayKey.split('-')[2]);
}

/**
 * The same day `months` months later, or the last day of that month when it has fewer days: 2026-01-31 plus one month
 * is 2026-02-28.
 */
export function addMonthsToDay(dayKey: string, months: number): string {
	const month = monthAfter(dayKey, months);
	return dayKeyIn(month, Math.min(dayOfMonthOf(dayKey), month.length));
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
	const skipDates = rule.skipDates;
	// Spread, because `every` passes over the holes of a list.
	if (isStated(skipDates) && !(Array.isArray(skipDates) && [...skipDates].every(isRealDay))) {
		return `A skipped day is not a day: ${String(skipDates)}.`;
	}
	return weekdayRuleProblem(rule);
}

/** Refuses a rule that cannot be counted, with a RangeError that says why (see {@link recurrenceRuleProblem}). */
export function assertRecurrenceRule(rule: IRecurrenceRule): void {
	const problem = recurrenceRuleProblem(rule);
	if (problem) {
		throw new RangeError(problem);
	}
}

/** How many months one step of a month-based rule takes; `null` for a rule that counts days or weeks. */
export function monthsPerRecurrenceStep(rule: IRecurrenceRule): number | null {
	const monthsPerStep = MONTHS_PER_STEP[rule.frequency];
	return monthsPerStep === undefined ? null : monthsPerStep * (rule.interval ?? 1);
}

/** The day of the month a month-based rule asks for: a number, or -1 for the last day. */
export function recurrenceDayOfMonth(rule: IRecurrenceRule): number {
	return rule.dayOfMonth ?? dayOfMonthOf(rule.startOn);
}

/** The day of the month a month-based rule lands on in `month`, or `null` when it leaves the month out. */
function ruleDayIn(rule: IRecurrenceRule, month: ICalendarMonth): number | null {
	if (isStated(rule.weekdayOfMonth)) {
		return weekdayOfMonthIn(month, rule.weekdayOfMonth);
	}
	const dayOfMonth = recurrenceDayOfMonth(rule);
	if (dayOfMonth === RECURRENCE_LAST_DAY_OF_MONTH) {
		return month.length;
	}
	if (rule.skipMissingDay && dayOfMonth > month.length) {
		return null;
	}
	return Math.min(dayOfMonth, month.length);
}

/** The day `days` after the rule's start, or `null` when that is after the last year. */
function dayAfterStart(rule: IRecurrenceRule, days: number): string | null {
	const utc = utcOf(rule.startOn) + days * MS_PER_DAY;
	return utc > LAST_UTC ? null : dayKeyOfUtc(utc);
}

/**
 * The `k`-th step of the rule counted from the month of `startOn`, ignoring its start, end and count; `null` when
 * the month of the step is left out, or the step comes after the last year.
 */
function stepDay(rule: IRecurrenceRule, k: number): string | null {
	const monthsPerStep = monthsPerRecurrenceStep(rule);
	if (monthsPerStep === null) {
		return dayAfterStart(rule, k * (rule.interval ?? 1) * DAYS_PER_STEP[rule.frequency]);
	}
	const month = monthAfter(rule.startOn, k * monthsPerStep);
	if (month.year > LAST_YEAR) {
		return null;
	}
	const day = ruleDayIn(rule, month);
	return day === null ? null : dayKeyIn(month, day);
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

/** Whether the rule may leave a month out, so that its occurrences are not one per step. */
function mayLeaveMonthsOut(rule: IRecurrenceRule): boolean {
	if (monthsPerRecurrenceStep(rule) === null) {
		return false;
	}
	if (isStated(rule.weekdayOfMonth)) {
		return mayMissWeekdayOfMonth(rule.weekdayOfMonth);
	}
	return !!rule.skipMissingDay && recurrenceDayOfMonth(rule) > SHORTEST_MONTH_DAYS;
}

/**
 * The days of a rule that may leave months out, found month by month. A rule whose day never comes, such as every
 * 30 February, ends with the last year and has none.
 */
function* daysOfMonthsWithTheDay(rule: IRecurrenceRule): Generator<string> {
	const monthsPerStep = monthsPerRecurrenceStep(rule);
	for (let k = 0; monthAfter(rule.startOn, k * monthsPerStep).year <= LAST_YEAR; k += 1) {
		const day = stepDay(rule, k);
		if (day !== null && day >= rule.startOn) {
			yield day;
		}
	}
}

/** The days of the rule from rank `firstIndex` on, ignoring its end day, its count and its skipped days. */
function* unboundedOccurrencesFrom(rule: IRecurrenceRule, firstIndex: number): Generator<string> {
	if (mayLeaveMonthsOut(rule)) {
		let index = 0;
		for (const day of daysOfMonthsWithTheDay(rule)) {
			if (index >= firstIndex) {
				yield day;
			}
			index += 1;
		}
		return;
	}
	const isWeekdayList = isStated(rule.weekdays);
	const startWeekday = weekdayOfUtc(utcOf(rule.startOn));
	const stepsBefore = isWeekdayList ? 0 : leadingSteps(rule);
	for (let index = firstIndex; ; index += 1) {
		const day = isWeekdayList
			? dayAfterStart(rule, listedWeekdayOffset(rule, startWeekday, index))
			: stepDay(rule, index + stepsBefore);
		if (day === null) {
			return;
		}
		yield day;
	}
}

/** The day of occurrence `index`, ignoring the rule's end day and count; `null` when the rule never comes to it. */
function unboundedOccurrence(rule: IRecurrenceRule, index: number): string | null {
	if (index < 0 && mayLeaveMonthsOut(rule)) {
		return null;
	}
	const next = unboundedOccurrencesFrom(rule, index).next();
	return next.done ? null : next.value;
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
 * A skipped day keeps its rank, so it is answered here.
 *
 * @throws RangeError when the rule cannot be counted (see {@link recurrenceRuleProblem}).
 */
export function occurrenceAt(rule: IRecurrenceRule, index: number): string | null {
	assertRecurrenceRule(rule);
	if (index < 0) {
		return null;
	}
	const day = unboundedOccurrence(rule, index);
	if (day === null || !isWithinLimits(rule, index, day)) {
		return null;
	}
	return day;
}

/** The rank of the last occurrence on or before `day` of a rule that may leave months out. */
function lastIndexMonthByMonth(rule: IRecurrenceRule, day: string): number {
	let index = -1;
	for (const occurrence of daysOfMonthsWithTheDay(rule)) {
		if (occurrence > day) {
			break;
		}
		index += 1;
	}
	return index;
}

/**
 * The rank of the last occurrence on or before `day`, ignoring the rule's end day and count; -1 when the first
 * occurrence is still ahead.
 *
 * @throws RangeError when the rule cannot be counted.
 */
export function lastOccurrenceIndexOnOrBefore(rule: IRecurrenceRule, day: string): number {
	assertRecurrenceRule(rule);
	if (isStated(rule.weekdays)) {
		return listedWeekdayIndexUpTo(rule, weekdayOfUtc(utcOf(rule.startOn)), daysBetween(rule.startOn, day));
	}
	if (mayLeaveMonthsOut(rule)) {
		return lastIndexMonthByMonth(rule, day);
	}
	const first = unboundedOccurrence(rule, 0);
	if (first === null || day < first) {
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
	let next = unboundedOccurrence(rule, index + 1);
	while (next !== null && next <= day) {
		index += 1;
		next = unboundedOccurrence(rule, index + 1);
	}
	return index;
}

/** The occurrences from rank `firstIndex` on, within the rule's end day and count, without its skipped days. */
function* occurrencesFrom(rule: IRecurrenceRule, firstIndex: number): Generator<string> {
	const skippedDays = new Set(rule.skipDates ?? []);
	let index = firstIndex;
	for (const day of unboundedOccurrencesFrom(rule, firstIndex)) {
		if (!isWithinLimits(rule, index, day)) {
			return;
		}
		if (!skippedDays.has(day)) {
			yield day;
		}
		index += 1;
	}
}

/**
 * The occurrences from `fromDay` to `toDay`, both included, within the rule's end day and count, without its
 * skipped days.
 *
 * @throws RangeError when the rule cannot be counted.
 */
export function occurrencesBetween(rule: IRecurrenceRule, fromDay: string, toDay: string): string[] {
	const days: string[] = [];
	const firstIndex = lastOccurrenceIndexOnOrBefore(rule, addDaysToDay(fromDay, -1)) + 1;
	for (const day of occurrencesFrom(rule, firstIndex)) {
		if (day > toDay) {
			break;
		}
		days.push(day);
	}
	return days;
}

/**
 * The next `count` occurrences after `afterDay`, within the rule's end day and count and without its skipped days:
 * what a preview shows.
 *
 * @throws RangeError when the rule cannot be counted.
 */
export function nextOccurrences(rule: IRecurrenceRule, afterDay: string, count: number): string[] {
	const days: string[] = [];
	const firstIndex = lastOccurrenceIndexOnOrBefore(rule, afterDay) + 1;
	const following = occurrencesFrom(rule, firstIndex);
	while (days.length < count) {
		const next = following.next();
		if (next.done) {
			break;
		}
		days.push(next.value);
	}
	return days;
}

/**
 * The period that starts on occurrence `index`: to the day before the next occurrence, which is its run day. The end
 * day and count of the rule bound occurrences, not periods: the last period still ends where the next step would
 * have started.
 *
 * @throws RangeError when the rule cannot be counted, or never comes to the occurrence or to the one after it.
 */
export function recurrencePeriodAt(rule: IRecurrenceRule, index: number): IRecurrencePeriod {
	assertRecurrenceRule(rule);
	const startDay = unboundedOccurrence(rule, index);
	const runDay = unboundedOccurrence(rule, index + 1);
	if (startDay === null || runDay === null) {
		throw new RangeError(`The recurrence never comes to the period of occurrence ${index}.`);
	}
	return { index, startDay, endDay: addDaysToDay(runDay, -1), runDay };
}
