import { TransformFnParams } from 'class-transformer';

/** ISO 8601 text in its extended form, the one the engine reads: the date, then optionally a time and a zone. */
const EXTENDED_ISO_INSTANT =
	/^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})(?:(?<time>[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)(?<zone>[Zz]|[+-]\d{2}(?::?\d{2})?)?)?$/;

/**
 * Reads an instant a caller sent, over REST or GraphQL, as a `Date`.
 *
 * Text is read without the spaces around it: the `DateTime` scalar accepts `" 2026-11-26T00:00:00.000Z "` once
 * trimmed, and the engine reads the same text with its spaces as no instant at all.
 *
 * @param sent The instant as it was sent: RFC 3339 or date text, a millisecond count, or a `Date`.
 * @returns The instant, or an invalid date when the text names none.
 */
export function instantOf(sent: Date | string | number): Date {
	if (typeof sent === 'string') {
		return instantOfText(sent.trim());
	}

	return new Date(sent);
}

/**
 * Only the extended form is read: the engine cannot read the basic form (`20261126T101530Z`), and its own parser rolls
 * a day the calendar does not have over, so 30 February would become 2 March. A date-time with no zone is read as UTC,
 * as the `DateTime` scalar documents: the engine reads it in the server's own zone, so the same request would name
 * another instant on each deployment. A date alone is already read as UTC.
 *
 * @param text The text, trimmed.
 * @returns The instant, or an invalid date when the text names none.
 */
function instantOfText(text: string): Date {
	const match = EXTENDED_ISO_INSTANT.exec(text);

	if (!match) {
		return new Date(Number.NaN);
	}

	if (!isCalendarDay(match)) {
		return new Date(Number.NaN);
	}

	if (isDateTimeWithoutZone(match)) {
		return new Date(`${text}Z`);
	}

	return new Date(text);
}

/**
 * @param match The text matched as extended ISO 8601.
 * @returns True when its date is a day the calendar has.
 */
function isCalendarDay(match: RegExpExecArray): boolean {
	const year = Number(match.groups.year);
	const month = Number(match.groups.month);
	const day = Number(match.groups.day);
	const date = new Date(Date.UTC(year, month - 1, day));
	const keepsYear = date.getUTCFullYear() === year;
	const keepsMonth = date.getUTCMonth() === month - 1;
	const keepsDay = date.getUTCDate() === day;

	return keepsYear && keepsMonth && keepsDay;
}

/**
 * @param match The text matched as extended ISO 8601.
 * @returns True when the text names a time of day and no zone.
 */
function isDateTimeWithoutZone(match: RegExpExecArray): boolean {
	const hasTime = match.groups.time !== undefined;
	const hasZone = match.groups.zone !== undefined;

	return hasTime && !hasZone;
}

/**
 * Reads a JSON body member declared as an instant (`instantOf`), for `@Transform` ahead of `@IsDate()`.
 *
 * Text and a number become a `Date` only when `instantOf` reads them as one, so the reading is its own check. Any other
 * value reaches `@IsDate()` as it was sent, which refuses it: the engine's own conversion would read `true` as an
 * instant in 1970. A `Date`, null and a missing member reach the handler as they came.
 *
 * @param params The member's value as the body carried it.
 * @returns The instant, or the value as it came.
 */
export function toSentInstant({ value }: TransformFnParams): unknown {
	if (!isInstantForm(value)) {
		return value;
	}

	const instant = instantOf(value);

	if (Number.isNaN(instant.getTime())) {
		return value;
	}

	return instant;
}

/**
 * @param value A body member's value.
 * @returns True when it is text or a number, the two forms a JSON body carries an instant in.
 */
function isInstantForm(value: unknown): value is string | number {
	const isText = typeof value === 'string';
	const isNumber = typeof value === 'number';

	return isText || isNumber;
}
