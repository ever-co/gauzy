import {
	IRecurrenceRule,
	IRecurrenceWeekdayOfMonth,
	RECURRENCE_LAST_WEEKDAY_OF_MONTH,
	RecurrenceFrequency,
	WeekDaysEnum
} from '@gauzy/contracts';

/**
 * The weekdays of a recurrence: a weekly rule on a list of weekdays, and a month-based rule on the nth or the last
 * weekday of its months. Weekdays and days are plain numbers here; `recurrence.rules.ts` turns them into day keys.
 */

/** The weekdays in the order of a week that starts on Monday. */
const WEEKDAYS: readonly WeekDaysEnum[] = Object.values(WeekDaysEnum);
const DAYS_PER_WEEK = WEEKDAYS.length;

/** The most times a weekday can come in one month. */
const MOST_WEEKDAYS_PER_MONTH = 5;

/** A month of the calendar; `monthIndex` counts from 0. */
export interface ICalendarMonth {
	year: number;
	monthIndex: number;
	/** Its number of days. */
	length: number;
}

/** How many days `weekday` comes after `from`, 0 to 6. */
function daysAfterWeekday(from: WeekDaysEnum, weekday: WeekDaysEnum): number {
	return (WEEKDAYS.indexOf(weekday) - WEEKDAYS.indexOf(from) + DAYS_PER_WEEK) % DAYS_PER_WEEK;
}

/** The weekday of a UTC midnight. */
export function weekdayOfUtc(utc: number): WeekDaysEnum {
	const daysAfterSunday = new Date(utc).getUTCDay();
	return WEEKDAYS[(daysAfterSunday + DAYS_PER_WEEK - 1) % DAYS_PER_WEEK];
}

/** The day of the month the nth or last weekday falls on, or `null` in a month that has no fifth one. */
export function weekdayOfMonthIn(month: ICalendarMonth, choice: IRecurrenceWeekdayOfMonth): number | null {
	if (choice.position === RECURRENCE_LAST_WEEKDAY_OF_MONTH) {
		const lastDay = weekdayOfUtc(Date.UTC(month.year, month.monthIndex, month.length));
		return month.length - daysAfterWeekday(choice.weekday, lastDay);
	}
	const firstDay = weekdayOfUtc(Date.UTC(month.year, month.monthIndex, 1));
	const day = 1 + daysAfterWeekday(firstDay, choice.weekday) + (choice.position - 1) * DAYS_PER_WEEK;
	return day <= month.length ? day : null;
}

/** Whether some month has no such weekday: only the fifth one can be missing. */
export function mayMissWeekdayOfMonth(choice: IRecurrenceWeekdayOfMonth): boolean {
	return choice.position === MOST_WEEKDAYS_PER_MONTH;
}

/** The listed weekdays once each, in the order of the rule's week. */
export function weekdaysInOrder(rule: IRecurrenceRule): WeekDaysEnum[] {
	const startWeekOn = rule.startWeekOn ?? WeekDaysEnum.MONDAY;
	return [...new Set(rule.weekdays)].sort(
		(one, other) => daysAfterWeekday(startWeekOn, one) - daysAfterWeekday(startWeekOn, other)
	);
}

/** A list of weekdays as places in the rule's week, 0 for the day the week starts on. */
interface IWeekPlan {
	/** The listed weekdays, earliest first. */
	places: number[];
	/** The place of the day the recurrence starts on. */
	startPlace: number;
	/** How many listed weekdays of the first week are over before the recurrence starts. */
	missedPlaces: number;
	/** From one week with occurrences to the next. */
	daysPerStep: number;
}

function weekPlanOf(rule: IRecurrenceRule, startWeekday: WeekDaysEnum): IWeekPlan {
	const startWeekOn = rule.startWeekOn ?? WeekDaysEnum.MONDAY;
	const places = weekdaysInOrder(rule).map((weekday) => daysAfterWeekday(startWeekOn, weekday));
	const startPlace = daysAfterWeekday(startWeekOn, startWeekday);
	return {
		places,
		startPlace,
		missedPlaces: places.filter((place) => place < startPlace).length,
		daysPerStep: (rule.interval ?? 1) * DAYS_PER_WEEK
	};
}

/** How many days after the start occurrence `index` of a rule with a list of weekdays comes. */
export function listedWeekdayOffset(rule: IRecurrenceRule, startWeekday: WeekDaysEnum, index: number): number {
	const { places, startPlace, missedPlaces, daysPerStep } = weekPlanOf(rule, startWeekday);
	const position = index + missedPlaces;
	const step = Math.floor(position / places.length);
	return step * daysPerStep + places[position - step * places.length] - startPlace;
}

/** The rank of the last listed weekday at most `offset` days after the start; -1 when the first is still ahead. */
export function listedWeekdayIndexUpTo(rule: IRecurrenceRule, startWeekday: WeekDaysEnum, offset: number): number {
	if (offset < 0) {
		return -1;
	}
	const { places, startPlace, missedPlaces, daysPerStep } = weekPlanOf(rule, startWeekday);
	const daysSinceFirstWeek = startPlace + offset;
	const step = Math.floor(daysSinceFirstWeek / daysPerStep);
	const dayOfStep = daysSinceFirstWeek % daysPerStep;
	const reachedPlaces = places.filter((place) => place <= dayOfStep).length;
	return step * places.length + reachedPlaces - missedPlaces - 1;
}

function isWeekday(value: unknown): boolean {
	return WEEKDAYS.includes(value as WeekDaysEnum);
}

/** What is wrong with the list of weekdays of a rule, or `null`. */
function weekdayListProblem(rule: IRecurrenceRule): string | null {
	const weekdays = rule.weekdays;
	if (weekdays === undefined || weekdays === null) {
		return null;
	}
	if (rule.frequency !== RecurrenceFrequency.WEEKLY) {
		return `A list of weekdays is for a weekly rule, not for ${rule.frequency}.`;
	}
	if (!Array.isArray(weekdays) || weekdays.length === 0) {
		return 'A list of weekdays names at least one weekday.';
	}
	// The place, not the value: an unknown weekday can be `undefined` itself, or a hole in the list.
	const unknownAt = weekdays.findIndex((weekday) => !isWeekday(weekday));
	return unknownAt === -1 ? null : `Unknown weekday: ${String(weekdays[unknownAt])}.`;
}

/** What is wrong with the weekday of the month of a rule, or `null`. */
function weekdayOfMonthProblem(rule: IRecurrenceRule): string | null {
	const choice = rule.weekdayOfMonth;
	if (choice === undefined || choice === null) {
		return null;
	}
	const isDayBased = rule.frequency === RecurrenceFrequency.DAILY || rule.frequency === RecurrenceFrequency.WEEKLY;
	if (isDayBased) {
		return `A weekday of the month is for a month-based rule, not for ${rule.frequency}.`;
	}
	if (rule.dayOfMonth !== undefined && rule.dayOfMonth !== null) {
		return 'A rule has a day of the month or a weekday of the month, not both.';
	}
	if (!isWeekday(choice.weekday)) {
		return `Unknown weekday: ${String(choice.weekday)}.`;
	}
	const position = choice.position;
	const isNth = Number.isInteger(position) && position >= 1 && position <= MOST_WEEKDAYS_PER_MONTH;
	if (!isNth && position !== RECURRENCE_LAST_WEEKDAY_OF_MONTH) {
		return `The position of a weekday is 1 to 5, or -1 for the last one: ${String(position)}.`;
	}
	return null;
}

/** What is wrong with the weekdays of a rule, or `null` when it states none or good ones. */
export function weekdayRuleProblem(rule: IRecurrenceRule): string | null {
	const startWeekOn = rule.startWeekOn;
	if (startWeekOn !== undefined && startWeekOn !== null && !isWeekday(startWeekOn)) {
		return `Unknown weekday: ${String(startWeekOn)}.`;
	}
	return weekdayListProblem(rule) ?? weekdayOfMonthProblem(rule);
}
