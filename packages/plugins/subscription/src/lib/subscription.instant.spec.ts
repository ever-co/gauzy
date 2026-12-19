/**
 * How the subscription routes read an instant a caller sent, over REST and GraphQL alike.
 *
 * A date-time with no zone is read as UTC whatever zone the server runs in. On a server outside UTC the engine's own
 * reading puts it on another instant, which is what the first case pins.
 *
 * A body member becomes a `Date` only when that reading names one instant; anything else, the basic ISO 8601 form
 * among it, reaches `@IsDate()` as it was sent.
 */

import { TransformFnParams } from 'class-transformer';
import { instantOf, toSentInstant } from './subscription.instant';

const NOVEMBER_26 = new Date('2026-11-26T00:00:00.000Z');
const NOVEMBER_26_AT_TEN = new Date('2026-11-26T10:15:30.000Z');

/** Text that names no single instant: forms the engine cannot read or reads loosely, and a day the calendar lacks. */
const UNREADABLE_TEXT: [string, string][] = [
	['the basic ISO 8601 form', '20261126T101530Z'],
	['a day the calendar does not have', '2026-02-30T10:15:30Z'],
	['a year and month alone', '2026-11'],
	['text that is not ISO 8601', 'November 26, 2026']
];

/** Values a JSON body carries in an instant's place that name no instant. */
const UNREADABLE_SENT: [string, unknown][] = [
	...UNREADABLE_TEXT,
	['a number no Date can hold', 1e20],
	['a boolean', true]
];

/**
 * @param value A body member's value.
 * @returns It as the REST routes read it ahead of `@IsDate()`.
 */
function readAsBodyMember(value: unknown): unknown {
	return toSentInstant({ value } as TransformFnParams);
}

describe('instantOf', () => {
	it.each([
		['a date-time', '2026-11-26T10:15:30', NOVEMBER_26_AT_TEN],
		['a date-time to the minute', '2026-11-26T10:15', new Date('2026-11-26T10:15:00.000Z')],
		['a date-time with a space for its T', '2026-11-26 10:15:30', NOVEMBER_26_AT_TEN],
		['a date-time with milliseconds', '2026-11-26T10:15:30.000', NOVEMBER_26_AT_TEN]
	])('reads %s with no zone as UTC', (_form, sent, expected) => {
		expect(instantOf(sent)).toEqual(expected);
	});

	it.each([
		['a date alone', '2026-11-26', NOVEMBER_26],
		['a date-time in UTC', '2026-11-26T10:15:30Z', NOVEMBER_26_AT_TEN],
		['a date-time with an offset', '2026-11-26T12:15:30+02:00', NOVEMBER_26_AT_TEN],
		['a date-time with a compact offset', '2026-11-26T05:15:30-0500', NOVEMBER_26_AT_TEN],
		['a date-time with a space for its T and an hour offset', '2026-11-26 12:15:30+02', NOVEMBER_26_AT_TEN],
		['a date-time with milliseconds in UTC', '2026-11-26T10:15:30.000Z', NOVEMBER_26_AT_TEN],
		['text with spaces around it', ' 2026-11-26T10:15:30Z ', NOVEMBER_26_AT_TEN]
	])('reads %s as it did', (_form, sent, expected) => {
		expect(instantOf(sent)).toEqual(expected);
	});

	it('reads a millisecond count and a Date as the instant they hold', () => {
		expect(instantOf(NOVEMBER_26.getTime())).toEqual(NOVEMBER_26);
		expect(instantOf(NOVEMBER_26)).toEqual(NOVEMBER_26);
	});

	it.each(UNREADABLE_TEXT)('reads %s as no instant', (_form, sent) => {
		expect(Number.isNaN(instantOf(sent).getTime())).toBe(true);
	});
});

describe('toSentInstant', () => {
	it.each([
		['extended ISO 8601 text', '2026-11-26T10:15:30Z'],
		['a millisecond count', NOVEMBER_26_AT_TEN.getTime()]
	])('reads %s as the instant it names', (_form, sent) => {
		expect(readAsBodyMember(sent)).toEqual(NOVEMBER_26_AT_TEN);
	});

	it.each(UNREADABLE_SENT)('hands %s on as it was sent, for @IsDate() to refuse', (_form, sent) => {
		expect(readAsBodyMember(sent)).toBe(sent);
	});
});
