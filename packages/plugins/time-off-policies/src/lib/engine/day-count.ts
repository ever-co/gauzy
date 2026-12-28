import * as moment from 'moment-timezone';
import {
	DayPortionEnum,
	ITimeOffCountedDay,
	ITimeOffDuration,
	ITimeOffRequestDraft,
	IWorkingCalendarDay,
	TimeOffErrorCode,
	TimeOffUnitEnum
} from '@gauzy/contracts';
import { CalendarDay, calendarSpan } from '@gauzy/core';
import { addDays, daysFrom, isCalendarDay } from './calendar-days';
import { ICalendarSources, ICountingSubject, workingCalendarDays } from './calendar-resolution';
import { IWorkingHours, WorkingHoursReader } from './hours';
import { IEntitlementYear, roundedQuantity, splitByPeriod } from './period-split';
import { requestedPortion, takenPartOfDay } from './portions';
import { TimeOffCountError } from './time-off-count.error';

/** The most days one request is counted for, the limit of the core deduction: a guard against a mistyped year. */
export const MAX_COUNTED_DAYS = 3 * 366;

/** The days a request can name; a year outside them is a slip of the keyboard. */
const FIRST_COUNTED_DAY = '1900-01-01';
const LAST_COUNTED_DAY = '9998-12-31';

/** The rules of a policy the counting follows. */
export interface ICountingPolicy extends IEntitlementYear {
	/** What the balance is kept in. */
	unit: TimeOffUnitEnum;
	/** Whether the rest days and holidays inside a request count. */
	countsNonWorkingDays?: boolean;
}

/** The dates of a request. */
export type ICountedRequest = Pick<
	ITimeOffRequestDraft,
	'start' | 'end' | 'startPortion' | 'endPortion' | 'durationUnit'
>;

/** Everything one count reads; the caller loads it, and the count reads nothing else. */
export interface ITimeOffCount {
	request: ICountedRequest;
	policy: ICountingPolicy;
	subject: ICountingSubject;
	calendars: ICalendarSources;
	workingHours: IWorkingHours;
	/** The zone the days of a request for whole or half days are read in, as the core module reads them. */
	timeZone?: string | null;
}

function invalidRange(): TimeOffCountError {
	return new TimeOffCountError(
		TimeOffErrorCode.INVALID_RANGE,
		'The time off needs a start and an end, and cannot end before it starts.'
	);
}

function isCounted(day: CalendarDay): boolean {
	return isCalendarDay(day) && day >= FIRST_COUNTED_DAY && day <= LAST_COUNTED_DAY;
}

function refuseUncountable(first: CalendarDay, last: CalendarDay): void {
	if (!isCounted(first) || !isCounted(last)) {
		throw invalidRange();
	}
	const days = daysFrom(first, last);
	if (days > MAX_COUNTED_DAYS) {
		throw new TimeOffCountError(
			TimeOffErrorCode.RANGE_TOO_LONG,
			`The time off covers ${days} days; at most ${MAX_COUNTED_DAYS} can be asked for at once.`
		);
	}
}

/** A request for whole and half days: each day takes a part of itself, or that part of its working hours. */
function countWholeDays({
	request,
	policy,
	subject,
	calendars,
	workingHours,
	timeZone
}: ITimeOffCount): ITimeOffCountedDay[] {
	const span = calendarSpan(request.start, request.end, timeZone);
	if (!span) {
		throw invalidRange();
	}
	refuseUncountable(span.first, span.last);
	const hoursReader = new WorkingHoursReader(workingHours);
	return workingCalendarDays(span.first, span.last, subject, calendars).map((day) => {
		const portion = requestedPortion(day.date, span, request);
		const part = takenPartOfDay(day, portion, policy.countsNonWorkingDays === true);
		const hours = part * hoursReader.hoursOf(day.date);
		return { ...day, portion, hours, amount: policy.unit === TimeOffUnitEnum.HOURS ? hours : part };
	});
}

function instantOf(value: Date | string): number {
	const instant = typeof value === 'string' ? moment.utc(value, moment.ISO_8601) : moment.utc(value);
	return instant.isValid() ? instant.valueOf() : Number.NaN;
}

/**
 * A request between two times: each day takes the working hours between them, in hours or as the part of its own
 * working hours. A shift over midnight belongs to the day it starts on, so the day before the first one takes the rest
 * of its shift. Where it runs into the shift of the next day, the hours they share are taken once, by the earlier one.
 */
function countHours({ request, policy, subject, calendars, workingHours }: ITimeOffCount): ITimeOffCountedDay[] {
	const from = instantOf(request.start);
	const to = instantOf(request.end);
	if (!(to > from)) {
		throw invalidRange();
	}
	const hoursReader = new WorkingHoursReader(workingHours);
	const first = hoursReader.dayOf(from);
	const last = hoursReader.dayOf(to - 1);
	refuseUncountable(first, last);

	let countedUntil = from;
	const countDay = (day: IWorkingCalendarDay): ITimeOffCountedDay => {
		const { hours, until } = hoursReader.takenBetween(day, countedUntil, to, policy.countsNonWorkingDays === true);
		countedUntil = until;
		const partOfDay = hours > 0 ? hours / hoursReader.hoursOf(day.date) : 0;
		const amount = policy.unit === TimeOffUnitEnum.HOURS ? hours : partOfDay;
		return { ...day, portion: DayPortionEnum.FULL, hours, amount };
	};
	return workingCalendarDays(addDays(first, -1), last, subject, calendars)
		.map(countDay)
		.filter((day) => day.date >= first || day.hours > 0);
}

/** Rounds what the days take so that the rounded days add up to the rounded total. */
function rounded(days: ReadonlyArray<ITimeOffCountedDay>): ITimeOffCountedDay[] {
	let exact = 0;
	let given = 0;
	return days.map((day) => {
		exact += day.amount;
		const amount = roundedQuantity(roundedQuantity(exact) - given);
		given = roundedQuantity(given + amount);
		return { ...day, hours: roundedQuantity(day.hours), amount };
	});
}

/**
 * Counts what a request takes, in the unit of its policy.
 *
 * Each day is read on the calendar that applies to the employee on it: rest days and holidays take nothing unless the
 * policy counts them, a half holiday leaves half a day, and a half day takes half. A request for hours takes the
 * working hours between its start and its end. Each day is charged to the entitlement period it falls in.
 *
 * @param count The request, the policy, and the calendars and hours of the employee.
 * @returns The days with what each takes, the charge of each entitlement period, and their total.
 * @throws TimeOffCountError `INVALID_RANGE`, `RANGE_TOO_LONG` or `HALF_DAY_ON_HOLIDAY`.
 */
export function countTimeOff(count: ITimeOffCount): ITimeOffDuration {
	const isForHours = count.request.durationUnit === TimeOffUnitEnum.HOURS;
	const days = rounded(isForHours ? countHours(count) : countWholeDays(count));
	const periods = splitByPeriod(days, count.policy);
	const total = periods.reduce((sum, { amount }) => roundedQuantity(sum + amount), 0);
	return { unit: count.policy.unit, total, periods, days };
}
