/**
 * Calendar arithmetic on whole numbers.
 *
 * A date is the number of days since 1970-01-01 and a date and time the number of milliseconds since its midnight in
 * UTC. The conversions are computed rather than read from `Date`, whose handling of years below 100 and of loose
 * date texts differs from one engine to another, so a browser and a server agree on every day.
 */

/** A calendar day split into its parts. */
export interface ICalendarDay {
	year: number;
	/** 1 to 12. */
	month: number;
	/** 1 to 31. */
	day: number;
}

/** Milliseconds in one day. */
export const MILLISECONDS_PER_DAY = 86_400_000;

/** The earliest and latest years a date may have, the years written with four digits. */
export const MIN_CALENDAR_YEAR = 1;
export const MAX_CALENDAR_YEAR = 9999;

/** A date written `YYYY-MM-DD`. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A date and time written in ISO 8601 with its offset: `2026-11-29T09:30:00Z`, `2026-11-29T09:30:00.250+01:00`. The
 * offset is required, because the same text without it is a different instant on every device. The groups are the
 * date, the hours and minutes, the seconds, the fraction of a second and the offset.
 */
const ISO_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * @param year A year.
 * @returns True for a leap year of the Gregorian calendar.
 */
export function isLeapYear(year: number): boolean {
	const divisibleByFour = year % 4 === 0;
	const century = year % 100 === 0;
	const divisibleByFourHundred = year % 400 === 0;
	const ordinaryLeapYear = divisibleByFour && !century;

	return ordinaryLeapYear || divisibleByFourHundred;
}

/**
 * @param year A year.
 * @param month A month, 1 to 12.
 * @returns How many days the month has.
 */
export function daysInMonth(year: number, month: number): number {
	if (month === 2) {
		if (isLeapYear(year)) {
			return 29;
		}

		return 28;
	}

	if ([4, 6, 9, 11].includes(month)) {
		return 30;
	}

	return 31;
}

/**
 * @param year A year.
 * @param month A month.
 * @param day A day of the month.
 * @returns True when the three name a day of the calendar, years 1 to 9999.
 */
export function isCalendarDay(year: number, month: number, day: number): boolean {
	const wholeNumbers = [year, month, day].every((part) => Number.isInteger(part));

	if (!wholeNumbers) {
		return false;
	}

	const yearFits = year >= MIN_CALENDAR_YEAR && year <= MAX_CALENDAR_YEAR;
	const monthFits = month >= 1 && month <= 12;

	if (!yearFits || !monthFits) {
		return false;
	}

	return day >= 1 && day <= daysInMonth(year, month);
}

/**
 * Days from 1970-01-01 to a day of the Gregorian calendar, by the civil-from-days algorithm in reverse.
 *
 * @param parts A day of the calendar.
 * @returns The day number.
 */
export function dayNumberOf(parts: ICalendarDay): number {
	let year = parts.year;

	if (parts.month <= 2) {
		year -= 1;
	}

	const era = Math.floor(year / 400);
	const yearOfEra = year - era * 400;
	let shiftedMonth = parts.month - 3;

	if (parts.month <= 2) {
		shiftedMonth = parts.month + 9;
	}

	const dayOfYear = Math.floor((153 * shiftedMonth + 2) / 5) + parts.day - 1;
	const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;

	return era * 146_097 + dayOfEra - 719_468;
}

/**
 * The day of the Gregorian calendar a day number falls on.
 *
 * @param dayNumber Days since 1970-01-01.
 * @returns The year, month and day.
 */
export function calendarDayOf(dayNumber: number): ICalendarDay {
	const shifted = dayNumber + 719_468;
	const era = Math.floor(shifted / 146_097);
	const dayOfEra = shifted - era * 146_097;
	const yearOfEra = Math.floor(
		(dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36_524) - Math.floor(dayOfEra / 146_096)) / 365
	);
	const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
	const shiftedMonth = Math.floor((5 * dayOfYear + 2) / 153);
	const day = dayOfYear - Math.floor((153 * shiftedMonth + 2) / 5) + 1;
	let month = shiftedMonth + 3;

	if (shiftedMonth >= 10) {
		month = shiftedMonth - 9;
	}

	let year = yearOfEra + era * 400;

	if (month <= 2) {
		year += 1;
	}

	return { year, month, day };
}

/**
 * @param dayNumber Days since 1970-01-01.
 * @returns True when the day falls in the years a date may have.
 */
export function isDayNumberInRange(dayNumber: number): boolean {
	const whole = Number.isInteger(dayNumber);
	const notBefore = dayNumber >= dayNumberOf({ year: MIN_CALENDAR_YEAR, month: 1, day: 1 });
	const notAfter = dayNumber <= dayNumberOf({ year: MAX_CALENDAR_YEAR, month: 12, day: 31 });

	return whole && notBefore && notAfter;
}

/**
 * @param text A date written `YYYY-MM-DD`.
 * @returns Its day number, or null when the text is not a day of the calendar.
 */
export function parseIsoDate(text: string): number | null {
	const match = ISO_DATE.exec(text);

	if (match === null) {
		return null;
	}

	const parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };

	if (!isCalendarDay(parts.year, parts.month, parts.day)) {
		return null;
	}

	return dayNumberOf(parts);
}

/**
 * @param value A number padded with zeroes.
 * @param width The digits it is written with.
 * @returns The padded text.
 */
function padded(value: number, width: number): string {
	return String(value).padStart(width, '0');
}

/**
 * @param dayNumber Days since 1970-01-01.
 * @returns The date written `YYYY-MM-DD`.
 */
export function formatIsoDate(dayNumber: number): string {
	const parts = calendarDayOf(dayNumber);

	return `${padded(parts.year, 4)}-${padded(parts.month, 2)}-${padded(parts.day, 2)}`;
}

/**
 * @param instant Milliseconds since 1970-01-01T00:00:00Z.
 * @returns The day in UTC the instant falls on.
 */
export function dayNumberOfInstant(instant: number): number {
	return Math.floor(instant / MILLISECONDS_PER_DAY);
}

/** The first and the last millisecond of the years a date and time may have, in UTC. */
const FIRST_INSTANT = dayNumberOf({ year: MIN_CALENDAR_YEAR, month: 1, day: 1 }) * MILLISECONDS_PER_DAY;
const LAST_INSTANT = (dayNumberOf({ year: MAX_CALENDAR_YEAR, month: 12, day: 31 }) + 1) * MILLISECONDS_PER_DAY - 1;

/**
 * @param instant Milliseconds since 1970-01-01T00:00:00Z.
 * @returns True when it is a whole number of milliseconds whose day in UTC falls in the years 1 to 9999, so that it
 * is written, and read back, as an ISO 8601 text of four-digit years.
 */
export function isInstantInRange(instant: number): boolean {
	const whole = Number.isInteger(instant);
	const notBefore = instant >= FIRST_INSTANT;
	const notAfter = instant <= LAST_INSTANT;

	return whole && notBefore && notAfter;
}

/**
 * @param milliseconds An exact count of milliseconds since 1970-01-01T00:00:00Z.
 * @returns The instant as a `number`, or null when it falls outside the years 1 to 9999. Inside them the count is
 * far below 2^53, so the conversion is exact.
 */
export function instantOfMilliseconds(milliseconds: bigint): number | null {
	const notBefore = milliseconds >= BigInt(FIRST_INSTANT);
	const notAfter = milliseconds <= BigInt(LAST_INSTANT);

	if (!notBefore || !notAfter) {
		return null;
	}

	return Number(milliseconds);
}

/**
 * @param text A date and time written in ISO 8601 with its offset.
 * @returns Its instant, or null when the text is not one.
 */
export function parseIsoDateTime(text: string): number | null {
	const match = ISO_DATE_TIME.exec(text);

	if (match === null) {
		return null;
	}

	if (parseIsoDate(match[1]) === null) {
		return null;
	}

	// `Date.parse` reads only the full form of the format the same way in every engine; a fraction of one or two
	// digits is outside it, so the text is written out in full first.
	const [, date, hoursAndMinutes, seconds = '00', fraction = '', offset] = match;
	const instant = Date.parse(`${date}T${hoursAndMinutes}:${seconds}.${fraction.padEnd(3, '0')}${offset}`);

	if (!isInstantInRange(instant)) {
		return null;
	}

	return instant;
}

/**
 * @param dayNumber A date.
 * @param months Months to add, negative to go back.
 * @returns The same day that many months away, or the last day of that month when it is shorter.
 */
export function addMonthsToDay(dayNumber: number, months: number): number {
	const parts = calendarDayOf(dayNumber);
	const monthIndex = parts.year * 12 + (parts.month - 1) + months;
	const year = Math.floor(monthIndex / 12);
	const month = monthIndex - year * 12 + 1;
	const day = Math.min(parts.day, daysInMonth(year, month));

	return dayNumberOf({ year, month, day });
}

/**
 * @param start A date.
 * @param end Another date.
 * @returns The whole months from the first to the second: a month counts once its day of the month is reached.
 * Negative when the second date is earlier.
 */
export function wholeMonthsBetween(start: number, end: number): number {
	if (end < start) {
		// Subtracted from zero rather than negated, which would answer -0 for less than a month.
		return 0 - wholeMonthsBetween(end, start);
	}

	const from = calendarDayOf(start);
	const to = calendarDayOf(end);
	const months = (to.year - from.year) * 12 + (to.month - from.month);

	if (to.day < from.day) {
		return months - 1;
	}

	return months;
}
