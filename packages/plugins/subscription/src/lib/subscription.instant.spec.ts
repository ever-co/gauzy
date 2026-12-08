/**
 * How the subscription routes read an instant a caller sent, over REST and GraphQL alike.
 *
 * A date-time with no zone is read as UTC whatever zone the server runs in. On a server outside UTC the engine's own
 * reading puts it on another instant, which is what the first case pins.
 */

import { instantOf } from './subscription.instant';

const NOVEMBER_26 = new Date('2026-11-26T00:00:00.000Z');
const NOVEMBER_26_AT_TEN = new Date('2026-11-26T10:15:30.000Z');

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
		['a date-time with milliseconds in UTC', '2026-11-26T10:15:30.000Z', NOVEMBER_26_AT_TEN],
		['text with spaces around it', ' 2026-11-26T10:15:30Z ', NOVEMBER_26_AT_TEN]
	])('reads %s as it did', (_form, sent, expected) => {
		expect(instantOf(sent)).toEqual(expected);
	});

	it('reads a millisecond count and a Date as the instant they hold', () => {
		expect(instantOf(NOVEMBER_26.getTime())).toEqual(NOVEMBER_26);
		expect(instantOf(NOVEMBER_26)).toEqual(NOVEMBER_26);
	});
});
