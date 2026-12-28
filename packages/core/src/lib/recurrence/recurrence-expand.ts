import * as moment from 'moment';
import 'moment-timezone';
import { IRecurrenceClock, IRecurrenceInstant, IRecurrenceRule, IRecurrenceSplit } from '@gauzy/contracts';
import {
	addDaysToDay,
	assertRecurrenceRule,
	isRealDay,
	lastOccurrenceIndexOnOrBefore,
	monthsPerRecurrenceStep,
	nextOccurrences,
	occurrencesBetween,
	recurrenceDayOfMonth,
	recurrenceRuleProblem
} from './recurrence.rules';

/**
 * A recurrence as instants: its days at a time of day in a named time zone, so the time on the clock stays the same
 * when the offset of the zone changes. And a series cut in two at one of its occurrences.
 */

const DAY_FORMAT = 'YYYY-MM-DD';
const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/** What is wrong with a time of day and its zone, or `null` when occurrences can start at it. */
export function recurrenceClockProblem(clock: IRecurrenceClock): string | null {
	if (typeof clock?.time !== 'string' || !TIME_OF_DAY_PATTERN.test(clock.time)) {
		return `The time of day is HH:mm or HH:mm:ss: ${String(clock?.time)}.`;
	}
	if (typeof clock.timeZone !== 'string' || moment.tz.zone(clock.timeZone) === null) {
		return `Unknown time zone: ${String(clock.timeZone)}.`;
	}
	return null;
}

function assertClock(clock: IRecurrenceClock): void {
	const problem = recurrenceClockProblem(clock);
	if (problem) {
		throw new RangeError(problem);
	}
}

/** The instant of a day at the time of the clock, both known to be good. */
function instantOn(day: string, clock: IRecurrenceClock): Date {
	return moment.tz(`${day}T${clock.time}`, clock.timeZone).toDate();
}

/**
 * The instant an occurrence on `day` starts at. A time the clocks jump over that day is moved on by the length of the
 * jump (02:30 becomes 03:30), and of a time that comes twice the first one is taken, as calendars do.
 *
 * @throws RangeError when the day, the time or the time zone does not exist.
 */
export function recurrenceInstantOn(day: string, clock: IRecurrenceClock): Date {
	assertClock(clock);
	if (!isRealDay(day)) {
		throw new RangeError(`The day of the occurrence is not a day: ${String(day)}.`);
	}
	return instantOn(day, clock);
}

/** The day an instant falls on in a time zone. */
function dayOfInstant(instant: Date, timeZone: string): string {
	const day = moment.utc(instant).tz(timeZone).format(DAY_FORMAT);
	if (!isRealDay(day)) {
		throw new RangeError(`A window of a recurrence starts and ends at a date of the years 100 to 9999: ${day}.`);
	}
	return day;
}

/**
 * The occurrences that start from `from` on and before `to`, earliest first, within the rule's end day and count and
 * without its skipped days. `from` is included and `to` is not, so windows that follow each other neither repeat nor
 * lose an occurrence. A caller that also wants what is still going on at `from` asks from that much earlier.
 *
 * @throws RangeError when the rule cannot be counted, or the time of day, the time zone or the window is not one.
 */
export function expandRecurrence(
	rule: IRecurrenceRule,
	clock: IRecurrenceClock,
	from: Date,
	to: Date
): IRecurrenceInstant[] {
	assertRecurrenceRule(rule);
	assertClock(clock);
	// A late time of day that the clocks jump over can start on the next day, so the day before is looked at too.
	const firstDay = addDaysToDay(dayOfInstant(from, clock.timeZone), -1);
	const lastDay = dayOfInstant(to, clock.timeZone);
	return occurrencesBetween(rule, firstDay, lastDay)
		.map((day) => ({ day, startAt: instantOn(day, clock) }))
		.filter(({ startAt }) => startAt >= from && startAt < to);
}

/**
 * Why a rule cannot be kept as a series, or `null` when it can: it cannot be counted, or it has no occurrence at all,
 * because it ends before its first one, skips every one, or asks for a day its months never have.
 */
export function recurrenceSeriesProblem(rule: IRecurrenceRule): string | null {
	const problem = recurrenceRuleProblem(rule);
	if (problem) {
		return problem;
	}
	const [first] = nextOccurrences(rule, addDaysToDay(rule.startOn, -1), 1);
	return first === undefined ? 'The recurrence has no occurrence.' : null;
}

/**
 * Cuts a series in two at its occurrence on `day`: the part before it, and this and the following ones. Together both
 * parts have exactly the days of the whole, and each skipped day goes to the part it is in. There is no part before
 * when every earlier occurrence is skipped: a series without an occurrence cannot be kept.
 *
 * @throws RangeError when the rule cannot be counted or has no occurrence on that day.
 */
export function splitRecurrence(rule: IRecurrenceRule, day: string): IRecurrenceSplit {
	assertRecurrenceRule(rule);
	const hasOccurrence = isRealDay(day) && occurrencesBetween(rule, day, day).length > 0;
	if (!hasOccurrence) {
		throw new RangeError(`The recurrence has no occurrence on ${String(day)}.`);
	}
	const before = partBefore(rule, day);
	return {
		before: recurrenceSeriesProblem(before) === null ? before : null,
		following: partFrom(rule, day, lastOccurrenceIndexOnOrBefore(rule, day))
	};
}

/** The rule up to the day before `day`. That end day is enough, so the count goes. */
function partBefore(rule: IRecurrenceRule, day: string): IRecurrenceRule {
	return {
		...rule,
		endOn: addDaysToDay(day, -1),
		maxOccurrences: null,
		...(rule.skipDates && { skipDates: rule.skipDates.filter((skipped) => skipped < day) })
	};
}

/** The rule from its occurrence on `day` on, which has `occurrencesBefore` occurrences before it. */
function partFrom(rule: IRecurrenceRule, day: string, occurrencesBefore: number): IRecurrenceRule {
	const maxOccurrences = rule.maxOccurrences ?? null;
	// A rule that keeps the day of its start must go on with that day: a series of the 31st cut in February stays one.
	const keepsStartDay = monthsPerRecurrenceStep(rule) !== null && !rule.weekdayOfMonth;
	return {
		...rule,
		startOn: day,
		...(keepsStartDay && { dayOfMonth: recurrenceDayOfMonth(rule) }),
		...(maxOccurrences !== null && { maxOccurrences: maxOccurrences - occurrencesBefore }),
		...(rule.skipDates && { skipDates: rule.skipDates.filter((skipped) => skipped > day) })
	};
}
