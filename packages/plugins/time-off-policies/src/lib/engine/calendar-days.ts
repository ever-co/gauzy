import { CalendarDay } from '@gauzy/core';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a text is written as a calendar day, `YYYY-MM-DD`. */
export function isCalendarDay(text: string): boolean {
	return CALENDAR_DAY.test(text);
}

/** Midnight UTC of a calendar day: a day is a date here, and no zone moves it. */
function utcMidnightOf(day: CalendarDay): number {
	return Date.parse(`${day}T00:00:00Z`);
}

/** `0` for Sunday to `6` for Saturday. */
export function weekdayOf(day: CalendarDay): number {
	return new Date(utcMidnightOf(day)).getUTCDay();
}

/** The day `count` days after `day`, or before it when `count` is negative. */
export function addDays(day: CalendarDay, count: number): CalendarDay {
	return new Date(utcMidnightOf(day) + count * MS_PER_DAY).toISOString().slice(0, 10);
}

/** How many days there are from `first` to `last`, both included; none when `last` is before `first`. */
export function daysFrom(first: CalendarDay, last: CalendarDay): number {
	return Math.max((utcMidnightOf(last) - utcMidnightOf(first)) / MS_PER_DAY + 1, 0);
}

/** The days from `first` to `last`, both included. */
export function eachDay(first: CalendarDay, last: CalendarDay): CalendarDay[] {
	return Array.from({ length: daysFrom(first, last) }, (_day, index) => addDays(first, index));
}

/** The day of a month and year; the last day of the month where it has fewer days, so 29 February is the 28th. */
export function dayOfYear(year: number, month: number, dayOfMonth: number): CalendarDay {
	const lastOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
	const day = Math.min(dayOfMonth, lastOfMonth);
	return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
