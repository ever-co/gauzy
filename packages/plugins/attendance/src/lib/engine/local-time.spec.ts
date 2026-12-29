import { addDays, instantAt, localDateOf, periodOn } from './local-time';

const BERLIN = 'Europe/Berlin';

describe('local time of a zone', () => {
	it('knows the instant of a clock time in winter and in summer', () => {
		expect(instantAt('2027-02-01', '07:00', BERLIN)).toEqual(new Date('2027-02-01T06:00:00.000Z'));
		expect(instantAt('2027-07-01', '07:00', BERLIN)).toEqual(new Date('2027-07-01T05:00:00.000Z'));
	});

	it('reads a skipped time an hour later and the first of a repeated one', () => {
		expect(instantAt('2027-03-28', '02:30', BERLIN)).toEqual(new Date('2027-03-28T01:30:00.000Z'));
		expect(instantAt('2027-10-31', '02:30', BERLIN)).toEqual(new Date('2027-10-31T00:30:00.000Z'));
	});

	it('knows the date of an instant where it happens, not in UTC', () => {
		const instant = new Date('2027-02-01T23:30:00.000Z');

		expect(localDateOf(instant, BERLIN)).toBe('2027-02-02');
		expect(localDateOf(instant, 'America/New_York')).toBe('2027-02-01');
	});

	it('counts days over the end of a month, a year and a clock change', () => {
		expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
		expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
		expect(addDays('2027-03-27', 2)).toBe('2027-03-29');
	});

	it('ends a period on the next day when its end is not after its start', () => {
		expect(periodOn('2027-02-01', '22:00', '06:00', BERLIN).endsAt).toEqual(new Date('2027-02-02T05:00:00.000Z'));
		expect(periodOn('2027-02-01', '08:00', '16:00', BERLIN).endsAt).toEqual(new Date('2027-02-01T15:00:00.000Z'));
	});

	it.each([
		['2027-02-01', '25:00', BERLIN],
		['2027-02-30', '08:00', BERLIN],
		['2027-02-01', '08:00', 'Berlin'],
		['2027-02-01', '8 am', BERLIN]
	])('refuses %s %s in %s', (date, time, timeZone) => {
		expect(() => instantAt(date, time, timeZone)).toThrow(RangeError);
	});
});
