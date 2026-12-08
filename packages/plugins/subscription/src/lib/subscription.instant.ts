import { TransformFnParams } from 'class-transformer';
import { isISO8601 } from 'class-validator';

/** ISO 8601 text in its extended form, the one the engine reads: the date, then optionally a time and a zone. */
const EXTENDED_ISO_INSTANT =
	/^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})(?:(?<time>[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)(?<zone>[Zz]|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Reads an instant a caller sent, over REST or GraphQL, as a `Date`.
 *
 * Text is read without the spaces around it: the `DateTime` scalar accepts `" 2026-11-26T00:00:00.000Z "` once
 * trimmed, and the engine reads the same text with its spaces as no instant at all.
 *
 * @param sent The instant as it was sent: RFC 3339 or date text, a millisecond count, or a `Date`.
 * @returns The instant.
 */
export function instantOf(sent: Date | string | number): Date {
	if (typeof sent === 'string') {
		return instantOfText(sent.trim());
	}

	return new Date(sent);
}

/**
 * A date-time with no zone is read as UTC, as the `DateTime` scalar documents: the engine reads it in the server's own
 * zone, so the same request would name another instant on each deployment. A date alone is already read as UTC.
 *
 * @param text The text, trimmed.
 * @returns The instant.
 */
function instantOfText(text: string): Date {
	const match = EXTENDED_ISO_INSTANT.exec(text);

	if (isDateTimeWithoutZone(match)) {
		return new Date(`${text}Z`);
	}

	return new Date(text);
}

/**
 * @param match The text matched as extended ISO 8601, or null when it is not.
 * @returns True when the text names a time of day and no zone.
 */
function isDateTimeWithoutZone(match: RegExpExecArray | null): boolean {
	if (!match) {
		return false;
	}

	const hasTime = match.groups.time !== undefined;
	const hasZone = match.groups.zone !== undefined;

	return hasTime && !hasZone;
}

/**
 * Reads a JSON body member declared as an instant (`instantOf`), for `@Transform` ahead of `@IsDate()`.
 *
 * Only ISO 8601 text on a day the calendar has and a finite millisecond count are read. Any other value reaches
 * `@IsDate()` as it was sent, which refuses it: the engine's own conversion would read `true` as an instant in 1970
 * and `"2026-02-30"` as 2 March. A `Date`, null and a missing member reach the handler as they came.
 *
 * @param params The member's value as the body carried it.
 * @returns The instant, or the value as it came.
 */
export function toSentInstant({ value }: TransformFnParams): unknown {
	if (isInstantText(value)) {
		return instantOf(value);
	}

	if (isMillisecondCount(value)) {
		return instantOf(value);
	}

	return value;
}

/**
 * @param value A body member's value.
 * @returns True when it is ISO 8601 text, spaces around it aside, on a day the calendar has.
 */
function isInstantText(value: unknown): value is string {
	if (typeof value !== 'string') {
		return false;
	}

	return isISO8601(value.trim(), { strict: true });
}

/**
 * @param value A body member's value.
 * @returns True when it is a number a millisecond count can be.
 */
function isMillisecondCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}
