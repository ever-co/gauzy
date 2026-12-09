import { calendarDayOf, moduleDurationDaysOf } from './module-duration';

/**
 * New York in winter (UTC-5), west of Greenwich, where a UTC-midnight date read in local time falls on the day before.
 *
 * The test's own `process.env` is a copy, so setting `TZ` in it moves no clock: the local-date readers the code uses
 * are made to answer as New York's instead, whatever zone the machine running the test is in.
 */
const NEW_YORK_OFFSET_MS = 5 * 60 * 60 * 1000;

function readDatesInNewYork(): void {
	const inNewYork = (date: Date) => new Date(date.getTime() - NEW_YORK_OFFSET_MS);
	jest.spyOn(Date.prototype, 'getFullYear').mockImplementation(function (this: Date) {
		return inNewYork(this).getUTCFullYear();
	});
	jest.spyOn(Date.prototype, 'getMonth').mockImplementation(function (this: Date) {
		return inNewYork(this).getUTCMonth();
	});
	jest.spyOn(Date.prototype, 'getDate').mockImplementation(function (this: Date) {
		return inNewYork(this).getUTCDate();
	});
}

/** A day's midnight in New York, as the date picker gives it there. */
const pickerMidnight = (isoDate: string) => new Date(`${isoDate}T05:00:00.000Z`);

describe('module duration, west of Greenwich', () => {
	beforeEach(() => readDatesInNewYork());
	afterEach(() => jest.restoreAllMocks());

	it('reads dates as New York does: a UTC midnight is the evening before', () => {
		expect(new Date('2027-02-03T00:00:00.000Z').getDate()).toBe(2);
		expect(pickerMidnight('2027-02-03').getDate()).toBe(3);
	});

	it('counts a picker start and a date-only end on the next day as two days', () => {
		expect(moduleDurationDaysOf(pickerMidnight('2027-02-02'), '2027-02-03')).toBe(2);
	});

	it('reads a UTC-midnight end as the day it names', () => {
		expect(moduleDurationDaysOf(pickerMidnight('2027-02-02'), '2027-02-03T00:00:00.000Z')).toBe(2);
		expect(calendarDayOf('2027-02-03T00:00:00.000Z')).toBe(calendarDayOf(pickerMidnight('2027-02-03')));
	});

	it('reads a saved picker date as its local day', () => {
		// The picker's local midnights, as the server sends them back.
		expect(moduleDurationDaysOf('2027-02-02T05:00:00.000Z', '2027-02-03T05:00:00.000Z')).toBe(2);
	});

	it('counts a module that starts and ends the same day as one day', () => {
		expect(moduleDurationDaysOf(pickerMidnight('2027-02-03'), '2027-02-03')).toBe(1);
	});

	it('has no duration without both dates, or with the end before the start', () => {
		expect(moduleDurationDaysOf(null, '2027-02-03')).toBeNull();
		expect(moduleDurationDaysOf(pickerMidnight('2027-02-03'), '')).toBeNull();
		expect(moduleDurationDaysOf('2027-02-04', '2027-02-03')).toBeNull();
		expect(moduleDurationDaysOf('not a date', '2027-02-03')).toBeNull();
	});
});
