import {
	IRecurrenceRule,
	IRecurrenceText,
	IRecurrenceWeekdayOfMonth,
	RECURRENCE_LAST_DAY_OF_MONTH,
	RECURRENCE_LAST_WEEKDAY_OF_MONTH,
	RecurrenceFrequency,
	RecurrenceTextParam,
	WeekDaysEnum
} from '@gauzy/contracts';
import {
	addMonthsToDay,
	assertRecurrenceRule,
	monthsPerRecurrenceStep,
	recurrenceDayOfMonth
} from './recurrence.rules';
import { mayMissWeekdayOfMonth, weekdayOfUtc, weekdaysInOrder } from './recurrence-weekday.rules';

/**
 * A recurrence in plain words, as translation keys and what fills them in, never as text of one language: the reader's
 * client says them. Every text stands on its own and they are said one after the other. The texts of the API are in
 * `i18n/<language>/RECURRENCE.json`.
 */

const NAMESPACE = 'RECURRENCE';
const MONTHS_PER_YEAR = 12;

const MONTHS = [
	'JANUARY',
	'FEBRUARY',
	'MARCH',
	'APRIL',
	'MAY',
	'JUNE',
	'JULY',
	'AUGUST',
	'SEPTEMBER',
	'OCTOBER',
	'NOVEMBER',
	'DECEMBER'
];

/** The last day of the January of a year without a leap day. */
const JANUARY_OF_A_COMMON_YEAR = '2001-01-31';

const POSITIONS: Readonly<Record<number, string>> = {
	1: 'FIRST',
	2: 'SECOND',
	3: 'THIRD',
	4: 'FOURTH',
	5: 'FIFTH',
	[RECURRENCE_LAST_WEEKDAY_OF_MONTH]: 'LAST'
};

function textOf(key: string, params?: Record<string, RecurrenceTextParam>): IRecurrenceText {
	return { key: `${NAMESPACE}.${key}`, ...(params && { params }) };
}

/** `EVERY_<unit>` for each one, `EVERY_N_<unit>S` with the `count` for every few. */
function everyText(unit: string, count: number, params?: Record<string, RecurrenceTextParam>): IRecurrenceText {
	return count === 1 ? textOf(`EVERY_${unit}`, params) : textOf(`EVERY_N_${unit}S`, { count, ...params });
}

function weekdayText(weekday: WeekDaysEnum): IRecurrenceText {
	return textOf(`WEEKDAY.${weekday}`);
}

function weekdayOfMonthText(choice: IRecurrenceWeekdayOfMonth): IRecurrenceText {
	return textOf(`WEEKDAY_OF_MONTH.${POSITIONS[choice.position]}.${choice.weekday}`);
}

/** Where in each month the rule lands. */
function placeInMonth(rule: IRecurrenceRule): IRecurrenceText {
	if (rule.weekdayOfMonth) {
		return weekdayOfMonthText(rule.weekdayOfMonth);
	}
	const day = recurrenceDayOfMonth(rule);
	return day === RECURRENCE_LAST_DAY_OF_MONTH ? textOf('LAST_DAY_OF_MONTH') : textOf('DAY_OF_MONTH', { day });
}

/** Where in each year the rule lands. */
function placeInYear(rule: IRecurrenceRule, monthIndex: number): IRecurrenceText {
	const month = textOf(`MONTH.${MONTHS[monthIndex]}`);
	if (rule.weekdayOfMonth) {
		return textOf('WEEKDAY_OF_YEAR', { weekday: weekdayOfMonthText(rule.weekdayOfMonth), month });
	}
	const day = recurrenceDayOfMonth(rule);
	return day === RECURRENCE_LAST_DAY_OF_MONTH
		? textOf('LAST_DAY_OF_YEAR_MONTH', { month })
		: textOf('DAY_OF_YEAR', { month, day });
}

/** The months, from 0, that a rule of `monthsPerStep` months comes to. */
function monthsComeTo(startMonth: number, monthsPerStep: number): number[] {
	return MONTHS.map((_name, step) => (startMonth + step * monthsPerStep) % MONTHS_PER_YEAR);
}

/** Whether the rule comes to a month that can be too short for its day, or can lack its fifth weekday. */
function canMissItsDay(rule: IRecurrenceRule, months: number[]): boolean {
	if (rule.weekdayOfMonth) {
		return mayMissWeekdayOfMonth(rule.weekdayOfMonth);
	}
	const day = recurrenceDayOfMonth(rule);
	return months.some((month) => day > Number(addMonthsToDay(JANUARY_OF_A_COMMON_YEAR, month).slice(-2)));
}

/**
 * How a month-based rule repeats, and what it does in a month without its day when it can come to one. Whole years are
 * counted from the interval itself, because a very long one is no longer an exact number in months.
 */
function monthBasedTexts(rule: IRecurrenceRule, monthsPerUnit: number): IRecurrenceText[] {
	const startMonth = Number(rule.startOn.slice(5, 7)) - 1;
	const interval = rule.interval ?? 1;
	const unitsPerYear = MONTHS_PER_YEAR / monthsPerUnit;
	const monthsPastWholeYears = (interval % unitsPerYear) * monthsPerUnit;
	const isYearly = monthsPastWholeYears === 0;
	const repeats = isYearly
		? everyText('YEAR', interval / unitsPerYear, { on: placeInYear(rule, startMonth) })
		: everyText('MONTH', interval * monthsPerUnit, { on: placeInMonth(rule) });
	if (!canMissItsDay(rule, monthsComeTo(startMonth, monthsPastWholeYears))) {
		return [repeats];
	}
	const isLeftOut = !!rule.weekdayOfMonth || !!rule.skipMissingDay;
	const unit = isYearly ? 'YEAR' : 'MONTH';
	return [repeats, textOf(isLeftOut ? `${unit}_WITHOUT_DAY_SKIPPED` : `${unit}_WITHOUT_DAY_ENDS_ON_LAST`)];
}

/** How the rule repeats. */
function repeatTexts(rule: IRecurrenceRule): IRecurrenceText[] {
	const monthsPerUnit = monthsPerRecurrenceStep({ ...rule, interval: 1 });
	if (monthsPerUnit !== null) {
		return monthBasedTexts(rule, monthsPerUnit);
	}
	const interval = rule.interval ?? 1;
	if (rule.frequency === RecurrenceFrequency.DAILY) {
		return [everyText('DAY', interval)];
	}
	const weekdays = rule.weekdays ? weekdaysInOrder(rule) : [weekdayOfUtc(Date.parse(rule.startOn))];
	return [everyText('WEEK', interval, { weekdays: weekdays.map(weekdayText) })];
}

/**
 * The rule in words: how it repeats, what it does in a month without its day, when it ends, and the days it skips.
 * A skipped day is listed whether or not the rule comes to it.
 *
 * @throws RangeError when the rule cannot be counted.
 */
export function describeRecurrence(rule: IRecurrenceRule): IRecurrenceText[] {
	assertRecurrenceRule(rule);
	const texts = repeatTexts(rule);
	if (rule.endOn) {
		texts.push(textOf('UNTIL', { day: rule.endOn }));
	}
	if (rule.maxOccurrences !== undefined && rule.maxOccurrences !== null) {
		texts.push(textOf('TIMES', { count: rule.maxOccurrences }));
	}
	if (rule.skipDates?.length) {
		texts.push(textOf('EXCEPT', { days: [...new Set(rule.skipDates)].sort() }));
	}
	return texts;
}
