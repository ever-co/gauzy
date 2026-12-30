import { localDayOf, utcDayOf } from './hubstaff-run.model';

const HOUR_MS = 60 * 60 * 1000;

/** The day a date is written as, in the reader's time zone. */
const written = (date: Date | null) => date && [date.getFullYear(), date.getMonth() + 1, date.getDate()];

describe('the days of a Hubstaff run', () => {
	it.each([
		['2026-01-01', [2026, 1, 1]],
		['2026-02-28', [2026, 2, 28]],
		['2026-03-29', [2026, 3, 29]],
		['2026-12-31', [2026, 12, 31]]
	])('%s is written as that day, whatever the time zone of the reader', (day, expected) => {
		expect(written(localDayOf(day))).toEqual(expected);
	});

	it('stay the same day where the dates are written in a zone some hours away from the browser', () => {
		const noon = (localDayOf('2026-06-15') as Date).getTime();

		expect(written(new Date(noon - 11 * HOUR_MS))).toEqual([2026, 6, 15]);
		expect(written(new Date(noon + 11 * HOUR_MS))).toEqual([2026, 6, 15]);
	});

	it('are none for a run without them', () => {
		expect(localDayOf(undefined)).toBeNull();
		expect(localDayOf('')).toBeNull();
	});

	it('are asked with as UTC days', () => {
		expect(utcDayOf(new Date('2026-03-10T23:30:00-05:00'))).toBe('2026-03-11');
		expect(utcDayOf(new Date('2026-03-10T00:30:00+05:00'))).toBe('2026-03-09');
	});
});
