import type { Moment } from 'moment';
import { ITaskTemplateTask, ITaskTemplateWorkingCalendar } from '@gauzy/contracts';
import { moment } from '../core/moment-extend';
import {
	CalendarDay,
	DEFAULT_WEEKEND_DAYS,
	holidayDaysWithin,
	ITimeOffHolidayDates
} from '../time-off-balance/working-days';

const DAY_FORMAT = 'YYYY-MM-DD';

/**
 * How many days in a row a calendar may answer as non-working before the dating gives up: a calendar without a
 * working day for a whole year is a defect, and walking on would never end.
 */
export const MAX_NON_WORKING_DAYS_IN_A_ROW = 366;

/**
 * The most calendar days one line reads from its calendar, both ways and every load together: a hundred years. The
 * furthest a template reaches on a Monday to Friday calendar reads less than half of them; a calendar with hardly any
 * working day stops here instead of holding the server for minutes.
 */
export const MAX_CALENDAR_DAYS_SCANNED = 36525;

/** The first and last working day of a template task, as indexes on a {@link WorkingDayLine}. */
export interface IWorkingDaySpan {
	readonly start: number;
	readonly end: number;
}

/**
 * The working days a template task takes. Its offset is its first working day from the anchor; it lasts its
 * duration, and a milestone (duration 0) starts and ends on the same day.
 */
export function workingDaySpanOf(task: Pick<ITaskTemplateTask, 'offsetDays' | 'durationDays'>): IWorkingDaySpan {
	const start = task.offsetDays ?? 0;
	const days = Math.max(task.durationDays ?? 1, 1);
	return { start, end: start + days - 1 };
}

/** The day `days` calendar days after `day` (before it, when negative). */
export function addCalendarDays(day: CalendarDay, days: number): CalendarDay {
	return moment.utc(day, DAY_FORMAT, true).add(days, 'days').format(DAY_FORMAT);
}

/** Every calendar day from `from` to `to`, both included, earliest first. */
export function calendarDaysBetween(from: CalendarDay, to: CalendarDay): CalendarDay[] {
	const days: CalendarDay[] = [];
	for (let day = from; day <= to; day = addCalendarDays(day, 1)) {
		days.push(day);
	}
	return days;
}

/** The instant a calendar day starts in `timeZone`, the value a task's start and due dates hold. */
export function startOfCalendarDay(day: CalendarDay, timeZone: string): Date {
	return moment.tz(day, DAY_FORMAT, timeZone).toDate();
}

/**
 * The calendar day `value` names in `timeZone`: a `YYYY-MM-DD` day is that day, and an instant is the day it falls on
 * there, whatever its time of day.
 *
 * @returns The day, or `null` when the value is not a date.
 */
export function calendarDayIn(value: Date | string | null | undefined, timeZone: string): CalendarDay | null {
	if (isMissingDate(value)) {
		return null;
	}
	const isDayOnly = typeof value === 'string' && DAY_ONLY.test(value);
	if (isDayOnly) {
		return formattedDay(moment.utc(value, DAY_FORMAT, true));
	}
	return formattedDay(instantOf(value).tz(timeZone));
}

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function isMissingDate(value: unknown): boolean {
	if (value === null) {
		return true;
	}
	if (value === undefined) {
		return true;
	}
	return value === '';
}

/** A string is read as ISO 8601, never through `Date`'s own guessing. */
function instantOf(value: Date | string): Moment {
	if (typeof value === 'string') {
		return moment.utc(value, moment.ISO_8601);
	}
	return moment.utc(value);
}

function formattedDay(day: Moment): CalendarDay | null {
	if (!day.isValid()) {
		return null;
	}
	return day.format(DAY_FORMAT);
}

/**
 * The working days around an anchor day, read from a working calendar one window at a time: index 0 is the first
 * working day on or after the anchor, 1 the one after it, and -1 the last working day before the anchor.
 */
export class WorkingDayLine {
	private readonly onOrAfterAnchor: CalendarDay[] = [];
	private readonly beforeAnchor: CalendarDay[] = [];
	private loading: Promise<void> = Promise.resolve();
	private calendarDaysScanned = 0;

	constructor(
		private readonly anchor: CalendarDay,
		private readonly calendar: ITaskTemplateWorkingCalendar
	) {}

	/**
	 * Reads enough of the calendar to answer every index the spans name.
	 *
	 * Loads on one line run one after the other, in the order they are called: two at once would walk from the same
	 * day and keep it twice. A load that fails leaves the days it read, and the next load goes on from there.
	 */
	load(spans: ReadonlyArray<IWorkingDaySpan>): Promise<void> {
		const loaded = this.loading.then(() => this.loadNow(spans));
		this.loading = loaded.catch(() => undefined);
		return loaded;
	}

	private async loadNow(spans: ReadonlyArray<IWorkingDaySpan>): Promise<void> {
		const highest = spans.reduce((reach, span) => Math.max(reach, span.end), 0);
		const lowest = spans.reduce((reach, span) => Math.min(reach, span.start), 0);
		await this.collect(this.onOrAfterAnchor, highest + 1, this.anchor, 1);
		await this.collect(this.beforeAnchor, -lowest, addCalendarDays(this.anchor, -1), -1);
	}

	/**
	 * The working day at `index`, once {@link load} has read a span that reaches it.
	 *
	 * @throws RangeError for an index no loaded span reaches.
	 */
	dayAt(index: number): CalendarDay {
		const day = this.loadedDayAt(index);
		if (!day) {
			throw new RangeError(`The working day ${index} from ${this.anchor} was not loaded`);
		}
		return day;
	}

	private loadedDayAt(index: number): CalendarDay | undefined {
		if (index >= 0) {
			return this.onOrAfterAnchor[index];
		}
		return this.beforeAnchor[-index - 1];
	}

	private async collect(days: CalendarDay[], wanted: number, first: CalendarDay, step: 1 | -1): Promise<void> {
		let cursor = resumeFrom(days, first, step);
		let nonWorkingInARow = 0;
		while (days.length < wanted) {
			const length = this.takeWindowLength(wanted - days.length);
			const window = walkFrom(cursor, length, step);
			const nonWorking = await this.nonWorkingDaysOf(window);
			for (const day of window) {
				const isFull = days.length >= wanted;
				if (isFull) {
					return;
				}
				if (!nonWorking.has(day)) {
					days.push(day);
					nonWorkingInARow = 0;
					continue;
				}
				nonWorkingInARow += 1;
				assertWorkingDayWithinReach(nonWorkingInARow);
			}
			cursor = addCalendarDays(window[window.length - 1], step);
		}
	}

	/**
	 * The calendar days the next window reads, taken from what is left of {@link MAX_CALENDAR_DAYS_SCANNED}.
	 *
	 * @throws Error once the line has read all of them.
	 */
	private takeWindowLength(workingDays: number): number {
		const left = MAX_CALENDAR_DAYS_SCANNED - this.calendarDaysScanned;
		assertCalendarDaysLeft(left);
		const length = Math.min(windowLength(workingDays), left);
		this.calendarDaysScanned += length;
		return length;
	}

	private async nonWorkingDaysOf(window: CalendarDay[]): Promise<Set<CalendarDay>> {
		const [from, to] = [window[0], window[window.length - 1]].sort();
		return new Set(await this.calendar.nonWorkingDays(from, to));
	}
}

/**
 * Where a walk goes on: from `first` on the first load, else after the last working day an earlier load (or a load
 * that stopped half way) kept, so a wider span adds days rather than collecting the same ones again.
 */
function resumeFrom(days: ReadonlyArray<CalendarDay>, first: CalendarDay, step: 1 | -1): CalendarDay {
	if (days.length === 0) {
		return first;
	}
	return addCalendarDays(days[days.length - 1], step);
}

/** Calendar days to read for `workingDays` more working days: five in seven, plus room for holidays. */
function windowLength(workingDays: number): number {
	return Math.ceil((workingDays * 7) / 5) + 14;
}

/** `length` calendar days from `first`, in walking order. */
function walkFrom(first: CalendarDay, length: number, step: 1 | -1): CalendarDay[] {
	const days: CalendarDay[] = [];
	for (let index = 0; index < length; index++) {
		days.push(addCalendarDays(first, index * step));
	}
	return days;
}

function assertWorkingDayWithinReach(nonWorkingInARow: number): void {
	if (nonWorkingInARow > MAX_NON_WORKING_DAYS_IN_A_ROW) {
		throw new Error(`The working calendar has no working day in ${MAX_NON_WORKING_DAYS_IN_A_ROW} days in a row`);
	}
}

function assertCalendarDaysLeft(left: number): void {
	if (left <= 0) {
		throw new Error(
			`The working calendar has too few working days to date the template within ${MAX_CALENDAR_DAYS_SCANNED} calendar days`
		);
	}
}

/**
 * The working calendar used when the caller passes none: Saturday, Sunday and the organization's official holidays
 * are off. The holidays are read once, on first use.
 */
export class OfficialHolidayWorkingCalendar implements ITaskTemplateWorkingCalendar {
	private holidays: Promise<ReadonlyArray<ITimeOffHolidayDates>> | null = null;

	constructor(private readonly readHolidays: () => Promise<ReadonlyArray<ITimeOffHolidayDates>>) {}

	async nonWorkingDays(from: CalendarDay, to: CalendarDay): Promise<ReadonlyArray<CalendarDay>> {
		const holidays = await this.holidaysOnce();
		const nonWorking = new Set(holidayDaysWithin(holidays, from, to));
		for (const day of calendarDaysBetween(from, to)) {
			if (isWeekendDay(day)) {
				nonWorking.add(day);
			}
		}
		return [...nonWorking].sort();
	}

	private holidaysOnce(): Promise<ReadonlyArray<ITimeOffHolidayDates>> {
		if (!this.holidays) {
			this.holidays = this.readHolidays();
		}
		return this.holidays;
	}
}

function isWeekendDay(day: CalendarDay): boolean {
	const weekday = moment.utc(day, DAY_FORMAT, true).day();
	return DEFAULT_WEEKEND_DAYS.includes(weekday);
}
