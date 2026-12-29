import * as moment from 'moment-timezone';
import { DayPortionEnum, IWorkingCalendarDay, IWorkingHoursWindow, WorkingDayKindEnum } from '@gauzy/contracts';
import { CalendarDay, knownTimeZone } from '@gauzy/core';
import { addDays } from './calendar-days';

/** The hours an employee works on their working days. */
export interface IWorkingHours {
	/** The standard hours of the organization, in local time. */
	standard: ReadonlyArray<IWorkingHoursWindow>;
	/** The shift of the employee, by the day it starts on; the standard hours apply on a day that is left out. */
	byDate?: Readonly<Record<string, ReadonlyArray<IWorkingHoursWindow>>>;
	/** The most hours a day of standard hours counts, where a break lies inside them. */
	standardHoursPerDay?: number | null;
	/** The zone the hours are read in. Unset or unknown reads UTC. */
	timeZone?: string | null;
}

/** The working hours the settings of an organization describe. */
export interface IOrganizationHours {
	defaultStartTime?: string | null;
	defaultEndTime?: string | null;
	standardWorkHoursPerDay?: number | null;
}

/** An interval between two instants, in milliseconds. */
interface IInterval {
	from: number;
	to: number;
}

/** The working time of one day: its windows as instants, and the hours it counts for at most. */
interface IDayHours {
	intervals: IInterval[];
	hours: number;
}

/** What a request takes of the working time of one day. */
export interface ITakenHours {
	hours: number;
	/** The instant the taken time ends at; the first of the two instants when nothing is taken. */
	until: number;
}

const MS_PER_HOUR = 60 * 60 * 1000;
const DEFAULT_START_TIME = '09:00';
const DEFAULT_HOURS_PER_DAY = 8;
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d/;

/** `HH:mm` of a stored time of day, or none when it is not one. */
function timeOfDay(value: string | null | undefined): string | undefined {
	return TIME_OF_DAY.exec(value ?? '')?.[0];
}

function timeAfter(time: string, hours: number): string {
	return moment.utc(time, 'HH:mm').add(hours, 'hours').format('HH:mm');
}

/**
 * The standard hours of an organization: from its start of work to its end, at most its standard hours a day. What it
 * has not set is filled in from the rest, and eight hours from nine o'clock on apply where it set nothing.
 *
 * @param organization The working-hour settings of the organization.
 * @param timeZone The zone its hours are read in.
 * @returns The working hours of an employee without shifts.
 */
export function standardWorkingHours(organization: IOrganizationHours, timeZone?: string | null): IWorkingHours {
	const perDay = Number(organization.standardWorkHoursPerDay);
	const hoursPerDay = perDay > 0 && perDay <= 24 ? perDay : null;
	const from = timeOfDay(organization.defaultStartTime) ?? DEFAULT_START_TIME;
	const to = timeOfDay(organization.defaultEndTime) ?? timeAfter(from, hoursPerDay ?? DEFAULT_HOURS_PER_DAY);
	return { standard: [{ from, to }], standardHoursPerDay: hoursPerDay, timeZone };
}

function lengthOf(intervals: ReadonlyArray<IInterval>): number {
	return intervals.reduce((sum, { from, to }) => sum + (to - from), 0) / MS_PER_HOUR;
}

/** The part of the intervals between two instants. */
function within(intervals: ReadonlyArray<IInterval>, from: number, to: number): IInterval[] {
	return intervals
		.map((interval) => ({ from: Math.max(interval.from, from), to: Math.min(interval.to, to) }))
		.filter((interval) => interval.to > interval.from);
}

/** The windows as instants, in order, those that overlap or touch joined, so that no hour counts twice. */
function joined(intervals: ReadonlyArray<IInterval>): IInterval[] {
	const result: IInterval[] = [];
	for (const interval of [...intervals].sort((left, right) => left.from - right.from)) {
		const previous = result[result.length - 1];
		if (previous && interval.from <= previous.to) {
			previous.to = Math.max(previous.to, interval.to);
		} else {
			result.push({ ...interval });
		}
	}
	return result;
}

/** The instant half of the working time lies before. */
function middleOf(intervals: ReadonlyArray<IInterval>): number {
	let left = (lengthOf(intervals) * MS_PER_HOUR) / 2;
	for (const { from, to } of intervals) {
		if (to - from >= left) {
			return from + left;
		}
		left -= to - from;
	}
	return 0;
}

/** Reads the working hours of days and the part of them a request covers. */
export class WorkingHoursReader {
	private readonly zone: string;

	constructor(private readonly hours: IWorkingHours) {
		this.zone = knownTimeZone(hours.timeZone);
	}

	/** The day an instant falls on in the zone of the hours. */
	dayOf(instant: number): CalendarDay {
		return moment.tz(instant, this.zone).format('YYYY-MM-DD');
	}

	/** The working hours of a whole day, whether or not it is worked. */
	hoursOf(day: CalendarDay): number {
		return this.read(day).hours;
	}

	/** What is taken of the working time of a day between two instants. */
	takenBetween(day: IWorkingCalendarDay, from: number, to: number, countsNonWorkingDays: boolean): ITakenHours {
		const worked = this.workedOn(day, countsNonWorkingDays);
		const taken = within(worked.intervals, from, to);
		return { hours: Math.min(lengthOf(taken), worked.hours), until: taken[taken.length - 1]?.to ?? from };
	}

	/**
	 * The working time of a day that counts: only the half that is worked on a half holiday, and nothing on a rest day
	 * or a holiday, unless the policy counts non-working days.
	 */
	private workedOn(day: IWorkingCalendarDay, countsNonWorkingDays: boolean): IDayHours {
		const { intervals, hours } = this.read(day.date);
		if (countsNonWorkingDays || day.kind === WorkingDayKindEnum.WORKING_DAY) {
			return { intervals, hours };
		}
		if (day.kind !== WorkingDayKindEnum.HALF_HOLIDAY) {
			return { intervals: [], hours: 0 };
		}
		const middle = middleOf(intervals);
		const worked =
			day.holidayPortion === DayPortionEnum.FIRST_HALF
				? within(intervals, middle, Number.POSITIVE_INFINITY)
				: within(intervals, Number.NEGATIVE_INFINITY, middle);
		return { intervals: worked, hours: hours / 2 };
	}

	private read(day: CalendarDay): IDayHours {
		const shift = this.hours.byDate?.[day];
		const windows = (shift ?? this.hours.standard).map((window) => this.instantsOf(day, window));
		// A window inside the hour the clock skips in spring would end before it starts: nobody works it.
		const intervals = joined(windows.filter(({ from, to }) => to > from));
		const length = lengthOf(intervals);
		const limit = shift ? null : this.hours.standardHoursPerDay;
		return { intervals, hours: limit ? Math.min(length, limit) : length };
	}

	/** The window from the day on; one that ends at or before its start ends on the next day. */
	private instantsOf(day: CalendarDay, { from, to }: IWorkingHoursWindow): IInterval {
		const end = to <= from ? addDays(day, 1) : day;
		return { from: this.instantOf(day, from), to: this.instantOf(end, to) };
	}

	private instantOf(day: CalendarDay, time: string): number {
		return moment.tz(`${day} ${time}`, 'YYYY-MM-DD HH:mm', this.zone).valueOf();
	}
}
