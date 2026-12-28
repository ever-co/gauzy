import { dayOf, localDayOf } from './hubstaff-run.model';

const HOUR_MS = 60 * 60 * 1000;

describe('the days of a Hubstaff run', () => {
	it('are the days the server names, whatever the time zone of the reader', () => {
		for (const day of ['2026-01-01', '2026-02-28', '2026-03-29', '2026-12-31']) {
			expect(dayOf(localDayOf(day) as Date)).toBe(day);
		}
	});

	it('stay the same day where the dates are written in a zone some hours away from the browser', () => {
		const noon = (localDayOf('2026-06-15') as Date).getTime();

		expect(dayOf(new Date(noon - 11 * HOUR_MS))).toBe('2026-06-15');
		expect(dayOf(new Date(noon + 11 * HOUR_MS))).toBe('2026-06-15');
	});

	it('are none for a run without them', () => {
		expect(localDayOf(undefined)).toBeNull();
		expect(localDayOf('')).toBeNull();
	});
});
