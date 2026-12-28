/**
 * What a request for time off takes, on written-out calendars: the dates and the answers are worked out by hand, and
 * without any calendar the count is held against the one the core module makes.
 */
// The core barrel boots the whole application graph; the engine reads only its day arithmetic.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/time-off-balance/working-days'));

import {
	CalendarTargetEnum,
	DayPortionEnum,
	EntitlementPeriodEnum,
	HolidayKindEnum,
	IWorkingHoursWindow,
	TimeOffErrorCode,
	TimeOffUnitEnum,
	WorkingDayKindEnum
} from '@gauzy/contracts';
import { ITimeOffHolidayDates, workingDaysByYear } from '@gauzy/core';
import {
	countTimeOff,
	entitlementPeriodOf,
	ICalendarHoliday,
	ICalendarSources,
	ICountedRequest,
	ICountingCalendar,
	ICountingPolicy,
	ITimeOffCount,
	MAX_COUNTED_DAYS,
	standardWorkingHours,
	TimeOffCountError,
	workingCalendarDays
} from './index';

const { FULL, FIRST_HALF, SECOND_HALF } = DayPortionEnum;
const { EMPLOYEE, BRANCH, ORGANIZATION } = CalendarTargetEnum;

const holiday = (date: string, values: Partial<ICalendarHoliday> = {}): ICalendarHoliday => ({
	date,
	kind: HolidayKindEnum.PUBLIC,
	...values
});

/** Rests on Saturday and Sunday. Every 24 December is off from midday on. */
const BERLIN: ICountingCalendar = {
	id: 'berlin',
	weeklyRestDays: [0, 6],
	holidays: [
		holiday('2020-01-01', { isRecurring: true }),
		holiday('2026-04-03'),
		holiday('2026-04-06'),
		holiday('2020-05-01', { isRecurring: true }),
		holiday('2020-12-24', { isRecurring: true, halfDayPortion: SECOND_HALF, kind: HolidayKindEnum.COMPANY }),
		holiday('2020-12-25', { endDate: '2020-12-26', isRecurring: true })
	]
};

/** Rests on Friday and Saturday, and works on 1 May. */
const CAIRO: ICountingCalendar = { id: 'cairo', weeklyRestDays: [5, 6], holidays: [holiday('2026-04-25')] };

/** Works every day of the week. */
const EVERY_DAY: ICountingCalendar = { id: 'every-day', weeklyRestDays: [], holidays: [] };

const SUBJECT = { organizationId: 'org-1', branchId: 'branch-1', employeeId: 'employee-1' };

const POLICY: ICountingPolicy = { unit: TimeOffUnitEnum.DAYS, period: EntitlementPeriodEnum.CALENDAR_YEAR };
const HOURS_POLICY: ICountingPolicy = { ...POLICY, unit: TimeOffUnitEnum.HOURS };

const NINE_TO_FIVE: IWorkingHoursWindow[] = [{ from: '09:00', to: '17:00' }];
const NIGHT_SHIFT: IWorkingHoursWindow[] = [{ from: '22:00', to: '06:00' }];

/** The calendars of an organization that follows `calendar`. */
function following(calendar: ICountingCalendar): ICalendarSources {
	return {
		calendars: [BERLIN, CAIRO, EVERY_DAY],
		assignments: [
			{ calendarId: calendar.id, targetType: ORGANIZATION, targetId: 'org-1', effectiveFrom: '2020-01-01' }
		],
		officialHolidays: []
	};
}

/** Counts a request on the Berlin calendar, from nine to five, unless the case says otherwise. */
function count(request: ICountedRequest, values: Partial<Omit<ITimeOffCount, 'request'>> = {}) {
	return countTimeOff({
		request,
		policy: POLICY,
		subject: SUBJECT,
		calendars: following(BERLIN),
		workingHours: { standard: NINE_TO_FIVE, timeZone: 'Europe/Berlin' },
		...values
	});
}

/** Counts a request between two times. */
function countHours(start: string, end: string, values: Partial<Omit<ITimeOffCount, 'request'>> = {}) {
	return count({ start, end, durationUnit: TimeOffUnitEnum.HOURS }, { policy: HOURS_POLICY, ...values });
}

/** The code and the day a request is refused with. */
function refusalOf(counting: () => unknown): { code: TimeOffErrorCode; date?: string } | undefined {
	try {
		counting();
	} catch (error) {
		expect(error).toBeInstanceOf(TimeOffCountError);
		const { code, date } = error as TimeOffCountError;
		return { code, date };
	}
	return undefined;
}

describe('counting time off', () => {
	describe('on two calendars', () => {
		// Monday 27 April to Sunday 3 May 2026; Friday 1 May is a holiday in Berlin and a rest day in Cairo.
		const week = { start: '2026-04-27', end: '2026-05-03' };

		it('leaves out the holidays and the rest days of the calendar the employee is on', () => {
			expect(count(week).total).toBe(4);
			expect(count(week, { calendars: following(CAIRO) }).total).toBe(5);
		});

		it('says what each day is and what it takes', () => {
			const days = count(week).days.map(({ date, kind, amount }) => ({ date, kind, amount }));

			expect(days.slice(3)).toEqual([
				{ date: '2026-04-30', kind: WorkingDayKindEnum.WORKING_DAY, amount: 1 },
				{ date: '2026-05-01', kind: WorkingDayKindEnum.HOLIDAY, amount: 0 },
				{ date: '2026-05-02', kind: WorkingDayKindEnum.REST_DAY, amount: 0 },
				{ date: '2026-05-03', kind: WorkingDayKindEnum.REST_DAY, amount: 0 }
			]);
		});

		it('counts every day when the policy counts rest days and holidays', () => {
			expect(count(week, { policy: { ...POLICY, countsNonWorkingDays: true } }).total).toBe(7);
		});

		it('changes the calendar on the day an assignment takes effect, inside the request', () => {
			const calendars: ICalendarSources = {
				...following(BERLIN),
				assignments: [
					{ calendarId: 'berlin', targetType: EMPLOYEE, targetId: 'employee-1', effectiveFrom: '2025-01-01' },
					{ calendarId: 'cairo', targetType: EMPLOYEE, targetId: 'employee-1', effectiveFrom: '2026-04-30' }
				]
			};
			const { total, days } = count(week, { calendars });

			// Monday to Wednesday in Berlin; Thursday and Sunday in Cairo, which rests on Friday and Saturday.
			expect(total).toBe(5);
			expect(days.map((day) => day.calendarId)).toEqual([
				'berlin',
				'berlin',
				'berlin',
				'cairo',
				'cairo',
				'cairo',
				'cairo'
			]);
		});
	});

	describe('chooses the calendar of a day', () => {
		const calendarOn = (day: string, calendars: Partial<ICalendarSources>) =>
			workingCalendarDays(day, day, SUBJECT, { ...following(BERLIN), ...calendars })[0].calendarId;
		const assigned = (
			calendarId: string,
			targetType: CalendarTargetEnum,
			targetId: string,
			effectiveFrom: string
		) => ({
			calendarId,
			targetType,
			targetId,
			effectiveFrom
		});
		const ofOrganization = assigned('berlin', ORGANIZATION, 'org-1', '2026-01-01');
		const ofBranch = assigned('cairo', BRANCH, 'branch-1', '2026-02-01');
		const ofEmployee = assigned('every-day', EMPLOYEE, 'employee-1', '2026-03-01');

		it('from the employee, else the branch, else the organization, each from its first day on', () => {
			const assignments = [ofOrganization, ofBranch, ofEmployee];

			expect(calendarOn('2026-01-31', { assignments })).toBe('berlin');
			expect(calendarOn('2026-02-01', { assignments })).toBe('cairo');
			expect(calendarOn('2026-02-28', { assignments })).toBe('cairo');
			expect(calendarOn('2026-03-01', { assignments })).toBe('every-day');
		});

		it('from nobody else: not from another employee, branch or organization', () => {
			const assignments = [
				assigned('cairo', EMPLOYEE, 'employee-2', '2020-01-01'),
				assigned('cairo', BRANCH, 'branch-2', '2020-01-01'),
				assigned('cairo', ORGANIZATION, 'org-2', '2020-01-01')
			];

			expect(calendarOn('2026-05-01', { assignments })).toBeNull();
		});

		it('from the default calendar where no assignment names one, and passes over a calendar that is gone', () => {
			const calendars = [BERLIN, { ...CAIRO, isDefault: true }];

			expect(calendarOn('2026-05-01', { calendars, assignments: [] })).toBe('cairo');
			expect(
				calendarOn('2026-05-01', {
					calendars,
					assignments: [assigned('berlin', ORGANIZATION, 'org-1', '2026-01-01'), ofEmployee]
				})
			).toBe('berlin');
		});
	});

	describe('without any calendar', () => {
		const officialHolidays: ITimeOffHolidayDates[] = [
			{ date: '2020-01-01', isRecurring: true },
			{ date: '2020-12-24', endDate: '2021-01-02', isRecurring: true },
			{ date: '2023-02-28', endDate: '2023-03-01', isRecurring: true },
			{ date: '2026-05-14', endDate: '2026-05-17' },
			{ date: '2026-08-01' }
		];
		const calendars: ICalendarSources = { calendars: [], assignments: [], officialHolidays };

		it('counts every range as the core module does today, year by year', () => {
			// A fixed sequence of ranges between 2024 and 2028, so that a failure can be run again.
			let seed = 20_260_101;
			const next = (below: number) => {
				seed = (seed * 48_271) % 2_147_483_647;
				return seed % below;
			};
			const dayAt = (offset: number) => new Date(Date.UTC(2024, 0, 1 + offset)).toISOString().slice(0, 10);

			for (let round = 0; round < 400; round++) {
				const first = next(1400);
				const start = dayAt(first);
				const end = dayAt(first + next(420));
				const counted = count({ start, end }, { calendars });
				const today = workingDaysByYear(start, end, { holidays: officialHolidays });

				expect({
					start,
					end,
					charges: counted.periods.map(({ year, amount }) => ({ year, days: amount }))
				}).toEqual({ start, end, charges: today });
			}
		});
	});

	describe('in time zones', () => {
		it('reads the days a date picker stored as midnights in the zone of whoever picked them', () => {
			// Monday 2 to Friday 6 November 2026, picked in Berlin and in New York.
			const inBerlin = { start: '2026-11-01T23:00:00.000Z', end: '2026-11-06T22:59:59.999Z' };
			const inNewYork = { start: '2026-11-02T05:00:00.000Z', end: '2026-11-07T04:59:59.999Z' };

			for (const [request, timeZone] of [
				[inBerlin, 'Europe/Berlin'],
				[inNewYork, 'America/New_York']
			] as const) {
				const { total, days } = count(request, { timeZone });
				expect({ total, first: days[0].date, last: days[days.length - 1].date }).toEqual({
					total: 5,
					first: '2026-11-02',
					last: '2026-11-06'
				});
			}
		});

		it('reads a request for hours in the zone the working hours are in', () => {
			const [start, end] = ['2026-11-02T12:00:00Z', '2026-11-02T16:00:00Z'];

			// 13:00 to 17:00 in Berlin; 07:00 to 11:00 in New York, where work starts at nine.
			expect(countHours(start, end).total).toBe(4);
			expect(
				countHours(start, end, { workingHours: { standard: NINE_TO_FIVE, timeZone: 'America/New_York' } }).total
			).toBe(2);
		});
	});

	describe('for half days', () => {
		const monday = '2026-11-02';
		const wednesday = '2026-11-04';

		it.each([
			['the first half of a day', monday, FIRST_HALF, FIRST_HALF, 0.5],
			['one half where the other end names the whole day', monday, FULL, SECOND_HALF, 0.5],
			['both halves of a day', monday, FIRST_HALF, SECOND_HALF, 1],
			['from midday on', wednesday, SECOND_HALF, FULL, 2.5],
			['from midday on until midday', wednesday, SECOND_HALF, FIRST_HALF, 2]
		])('counts %s', (_what, end, startPortion, endPortion, total) => {
			expect(count({ start: monday, end, startPortion, endPortion }).total).toBe(total);
		});

		it('refuses a day that starts at midday and ends at midday', () => {
			const request = { start: monday, end: monday, startPortion: SECOND_HALF, endPortion: FIRST_HALF };

			expect(refusalOf(() => count(request))).toEqual({ code: TimeOffErrorCode.INVALID_RANGE, date: monday });
		});

		it('takes nothing for a half rest day', () => {
			expect(count({ start: '2026-11-07', end: '2026-11-07', startPortion: FIRST_HALF }).total).toBe(0);
		});

		it('refuses a half day on a holiday with its stable code, whatever the policy counts', () => {
			const friday = { start: '2026-05-01', end: '2026-05-01', startPortion: FIRST_HALF };
			const refusal = { code: 'TIME_OFF_HALF_DAY_ON_HOLIDAY', date: '2026-05-01' };

			expect(refusalOf(() => count(friday))).toEqual(refusal);
			expect(refusalOf(() => count(friday, { policy: { ...POLICY, countsNonWorkingDays: true } }))).toEqual(
				refusal
			);
			expect(refusalOf(() => count({ start: '2026-04-27', end: '2026-05-01', endPortion: FIRST_HALF }))).toEqual(
				refusal
			);
			// The same day is no holiday in Cairo, only a rest day.
			expect(count(friday, { calendars: following(CAIRO) }).total).toBe(0);
		});
	});

	describe('on a half holiday', () => {
		// Thursday 24 December 2026, off from midday on.
		const eve = '2026-12-24';

		it('leaves half a day to take', () => {
			const { total, days } = count({ start: eve, end: eve });

			expect(total).toBe(0.5);
			expect(days).toEqual([
				{
					date: eve,
					kind: WorkingDayKindEnum.HALF_HOLIDAY,
					holidayPortion: SECOND_HALF,
					workingDay: 0.5,
					calendarId: 'berlin',
					portion: FULL,
					hours: 4,
					amount: 0.5
				}
			]);
		});

		it('takes the half that is worked, and refuses the half that is off', () => {
			expect(count({ start: eve, end: eve, startPortion: FIRST_HALF }).total).toBe(0.5);
			expect(refusalOf(() => count({ start: eve, end: eve, startPortion: SECOND_HALF }))).toEqual({
				code: TimeOffErrorCode.HALF_DAY_ON_HOLIDAY,
				date: eve
			});
		});

		it('is a whole one when both halves are holidays, and none when the holiday is optional', () => {
			const [day, halves] = ['2026-11-02', [FIRST_HALF, SECOND_HALF]];
			const kindWith = (holidays: ICalendarHoliday[]) => {
				const calendar = { ...EVERY_DAY, holidays, isDefault: true };
				const sources = { calendars: [calendar], assignments: [], officialHolidays: [] };
				return workingCalendarDays(day, day, SUBJECT, sources)[0].kind;
			};

			expect(kindWith(halves.map((halfDayPortion) => holiday(day, { halfDayPortion })))).toBe(
				WorkingDayKindEnum.HOLIDAY
			);
			expect(kindWith([holiday(day, { kind: HolidayKindEnum.OPTIONAL })])).toBe(WorkingDayKindEnum.WORKING_DAY);
		});
	});

	describe('in hours', () => {
		it('takes the working hours of whole and half days', () => {
			const week = { start: '2026-11-02', end: '2026-11-06' };

			expect(count(week, { policy: HOURS_POLICY }).total).toBe(40);
			expect(count({ ...week, startPortion: SECOND_HALF }, { policy: HOURS_POLICY }).total).toBe(36);
		});

		it('takes only the working hours between two times', () => {
			// Monday 13:00 to Tuesday 11:00, and Friday 15:00 over the weekend to Monday 10:00.
			expect(countHours('2026-11-02T12:00:00Z', '2026-11-03T10:00:00Z').total).toBe(6);
			expect(countHours('2026-11-06T14:00:00Z', '2026-11-09T09:00:00Z').total).toBe(3);
			// Friday 1 May is a holiday.
			expect(countHours('2026-05-01T07:00:00Z', '2026-05-01T15:00:00Z').total).toBe(0);
		});

		it('turns hours into parts of the day they are taken on when the balance is kept in days', () => {
			expect(countHours('2026-11-02T12:00:00Z', '2026-11-03T10:00:00Z', { policy: POLICY }).total).toBe(0.75);
		});

		it('takes the worked half of a half holiday', () => {
			// 24 December from nine to five, then from two to five in the afternoon that is off.
			expect(countHours('2026-12-24T08:00:00Z', '2026-12-24T16:00:00Z').total).toBe(4);
			expect(countHours('2026-12-24T13:00:00Z', '2026-12-24T16:00:00Z').total).toBe(0);
		});

		it('takes the hours of the rest days and holidays when the policy counts them', () => {
			const policy = { ...HOURS_POLICY, countsNonWorkingDays: true };

			expect(countHours('2026-05-01T07:00:00Z', '2026-05-01T15:00:00Z', { policy }).total).toBe(8);
		});

		it('never takes more than the standard hours of a day with a break in it', () => {
			const workingHours = standardWorkingHours(
				{ defaultStartTime: '09:00', defaultEndTime: '18:00', standardWorkHoursPerDay: 8 },
				'Europe/Berlin'
			);

			expect(countHours('2026-11-02T08:00:00Z', '2026-11-02T17:00:00Z', { workingHours }).total).toBe(8);
			expect(
				count({ start: '2026-11-02', end: '2026-11-02' }, { workingHours, policy: HOURS_POLICY }).total
			).toBe(8);
		});

		it('charges the hours of a night shift to the day the shift starts on', () => {
			const workingHours = { standard: NIGHT_SHIFT, timeZone: 'Europe/Berlin' };
			// Tuesday 02:00 to 06:00 is the rest of the shift of Monday.
			const { total, days } = countHours('2026-11-03T01:00:00Z', '2026-11-03T05:00:00Z', { workingHours });

			expect(total).toBe(4);
			expect(days.map(({ date, amount }) => ({ date, amount }))).toEqual([
				{ date: '2026-11-02', amount: 4 },
				{ date: '2026-11-03', amount: 0 }
			]);

			// The night to 1 January 2027 is taken from 2026.
			const newYear = countHours('2026-12-31T23:00:00Z', '2027-01-01T05:00:00Z', { workingHours });
			expect(newYear.periods.map(({ year, amount }) => ({ year, amount }))).toEqual([{ year: 2026, amount: 6 }]);
		});

		it('counts an hour once where a shift runs into the shift of the next day', () => {
			const workingHours = {
				standard: NINE_TO_FIVE,
				byDate: { '2026-11-02': NIGHT_SHIFT, '2026-11-03': [{ from: '04:00', to: '12:00' }] },
				timeZone: 'UTC'
			};
			const amounts = (start: string, end: string, values: Partial<ITimeOffCount> = {}) =>
				countHours(start, end, { workingHours, ...values }).days.map((day) => day.amount);

			// The two hours both shifts hold belong to the night shift, which began first.
			expect(amounts('2026-11-03T04:00:00Z', '2026-11-03T06:00:00Z')).toEqual([2, 0]);
			// The night from Monday and the shift of Tuesday, 22:00 to 12:00: fourteen hours. The Sunday before is off.
			expect(amounts('2026-11-02T22:00:00Z', '2026-11-03T12:00:00Z')).toEqual([8, 6]);
			expect(amounts('2026-11-02T22:00:00Z', '2026-11-03T12:00:00Z', { policy: POLICY })).toEqual([1, 0.75]);
			// Nobody works the night shift of a holiday, so the shift of the next day keeps all of its hours.
			const calendars = {
				...following(EVERY_DAY),
				calendars: [{ ...EVERY_DAY, holidays: [holiday('2026-11-02')] }]
			};
			expect(amounts('2026-11-02T22:00:00Z', '2026-11-03T12:00:00Z', { calendars })).toEqual([0, 8]);
		});

		it('counts nothing for a window inside the hour the clock skips', () => {
			const night = {
				workingHours: { standard: [{ from: '02:30', to: '03:00' }], timeZone: 'Europe/Berlin' },
				calendars: following(EVERY_DAY),
				policy: HOURS_POLICY
			};

			// Sunday 29 March 2026: the clock in Berlin goes from 02:00 to 03:00.
			const byHours = countHours('2026-03-28T23:00:00Z', '2026-03-29T10:00:00Z', night);
			const wholeDay = count({ start: '2026-03-29', end: '2026-03-29' }, night);
			for (const { total, days } of [byHours, wholeDay]) {
				expect({ total, taken: days.filter((day) => day.hours !== 0 || day.amount !== 0) }).toEqual({
					total: 0,
					taken: []
				});
			}
		});

		it('counts the hours the clock really runs in a night it is set forward', () => {
			const night = {
				workingHours: { standard: NIGHT_SHIFT, timeZone: 'Europe/Berlin' },
				calendars: following(EVERY_DAY)
			};

			// Saturday 28 March 2026, 22:00, to Sunday 06:00: seven hours in Berlin.
			expect(countHours('2026-03-28T21:00:00Z', '2026-03-29T04:00:00Z', night).total).toBe(7);
			expect(countHours('2026-03-28T21:00:00Z', '2026-03-29T04:00:00Z', { ...night, policy: POLICY }).total).toBe(
				1
			);
		});

		it('follows the shift of a day where there is one, and the standard hours elsewhere', () => {
			const workingHours = {
				standard: NINE_TO_FIVE,
				byDate: { '2026-11-02': [{ from: '06:00', to: '10:00' }], '2026-11-03': [] },
				timeZone: 'Europe/Berlin'
			};
			const hours = count(
				{ start: '2026-11-02', end: '2026-11-04' },
				{ workingHours, policy: HOURS_POLICY }
			).days.map((day) => day.hours);

			expect(hours).toEqual([4, 0, 8]);
		});

		it('counts an hour once where two windows overlap', () => {
			const standard = [
				{ from: '09:00', to: '13:00' },
				{ from: '12:00', to: '17:00' }
			];

			expect(
				count({ start: '2026-11-02', end: '2026-11-02' }, { workingHours: { standard }, policy: HOURS_POLICY })
					.total
			).toBe(8);
		});

		it('rounds to two decimals so that the days add up to the total', () => {
			const workingHours = { standard: [{ from: '09:00', to: '18:00' }], timeZone: 'Europe/Berlin' };
			// Three of nine hours on Monday and on Tuesday: two thirds of a day.
			const { total, days, periods } = countHours('2026-11-02T14:00:00Z', '2026-11-03T11:00:00Z', {
				workingHours,
				policy: POLICY
			});

			expect(days.map((day) => day.amount)).toEqual([0.33, 0.34]);
			expect(total).toBe(0.67);
			expect(periods.map((period) => period.amount)).toEqual([0.67]);
		});

		it.each([
			[{}, [{ from: '09:00', to: '17:00' }], null],
			[{ standardWorkHoursPerDay: 6 }, [{ from: '09:00', to: '15:00' }], 6],
			[{ defaultStartTime: '20:00', standardWorkHoursPerDay: 8 }, [{ from: '20:00', to: '04:00' }], 8],
			[{ defaultStartTime: 'nine', standardWorkHoursPerDay: -1 }, [{ from: '09:00', to: '17:00' }], null]
		])('reads the standard hours of an organization that set %j', (organization, standard, standardHoursPerDay) => {
			expect(standardWorkingHours(organization, 'UTC')).toEqual({
				standard,
				standardHoursPerDay,
				timeZone: 'UTC'
			});
		});
	});

	describe('across entitlement periods', () => {
		it('takes each day from the calendar year it falls in', () => {
			// Monday 28 December 2026 to Friday 8 January 2027; 1 January is a holiday.
			expect(count({ start: '2026-12-28', end: '2027-01-08' }).periods).toEqual([
				{ periodStart: '2026-01-01', periodEnd: '2026-12-31', year: 2026, amount: 4 },
				{ periodStart: '2027-01-01', periodEnd: '2027-12-31', year: 2027, amount: 5 }
			]);
		});

		it('takes each day from the fiscal year of the organization', () => {
			const policy = { ...POLICY, period: EntitlementPeriodEnum.FISCAL_YEAR, fiscalYearStart: '2019-04-01' };

			// Monday 30 March to Friday 10 April 2026, with two holidays at Easter.
			expect(count({ start: '2026-03-30', end: '2026-04-10' }, { policy })).toMatchObject({
				total: 8,
				periods: [
					{ periodStart: '2025-04-01', periodEnd: '2026-03-31', year: 2025, amount: 2 },
					{ periodStart: '2026-04-01', periodEnd: '2027-03-31', year: 2026, amount: 6 }
				]
			});
		});

		it('takes each day from the year of the employee that began on the day they started work', () => {
			const policy = { ...POLICY, period: EntitlementPeriodEnum.ANNIVERSARY_YEAR, employmentStart: '2022-11-04' };

			expect(count({ start: '2026-11-02', end: '2026-11-06' }, { policy }).periods).toEqual([
				{ periodStart: '2025-11-04', periodEnd: '2026-11-03', year: 2025, amount: 2 },
				{ periodStart: '2026-11-04', periodEnd: '2027-11-03', year: 2026, amount: 3 }
			]);
		});

		it('begins the year of an employee who started on 29 February on the 28th in common years', () => {
			const year = { period: EntitlementPeriodEnum.ANNIVERSARY_YEAR, employmentStart: '2024-02-29' };

			expect(entitlementPeriodOf('2027-02-27', year)).toEqual({
				periodStart: '2026-02-28',
				periodEnd: '2027-02-27',
				year: 2026
			});
			expect(entitlementPeriodOf('2028-02-28', year)).toEqual({
				periodStart: '2027-02-28',
				periodEnd: '2028-02-28',
				year: 2027
			});
		});

		it('follows the calendar year while the date the policy follows is not known', () => {
			for (const period of [EntitlementPeriodEnum.FISCAL_YEAR, EntitlementPeriodEnum.ANNIVERSARY_YEAR]) {
				expect(entitlementPeriodOf('2026-07-01', { period })).toEqual({
					periodStart: '2026-01-01',
					periodEnd: '2026-12-31',
					year: 2026
				});
			}
		});

		it('charges no period for a request that takes nothing', () => {
			expect(count({ start: '2026-11-07', end: '2026-11-08' })).toMatchObject({ total: 0, periods: [] });
		});
	});

	describe('refuses', () => {
		const INVALID = { code: 'TIME_OFF_INVALID_RANGE', date: undefined };
		const HOURS = { durationUnit: TimeOffUnitEnum.HOURS };

		it.each<[string, ICountedRequest]>([
			['an end before the start', { start: '2026-11-03', end: '2026-11-02' }],
			['a start that is no date', { start: 'soon', end: '2026-11-02' }],
			['a missing end', { start: '2026-11-02', end: null }],
			['a mistyped year', { start: '0026-11-02', end: '0026-11-03' }],
			[
				'hours that end when they start',
				{ start: '2026-11-02T09:00:00Z', end: '2026-11-02T09:00:00Z', ...HOURS }
			],
			['hours without an end', { start: '2026-11-02T09:00:00Z', end: null, ...HOURS }],
			['hours in a mistyped year', { start: '+020260-11-02T09:00:00Z', end: '+020260-11-02T10:00:00Z', ...HOURS }]
		])('%s', (_what, request) => {
			expect(refusalOf(() => count(request))).toEqual(INVALID);
		});

		it('more days than one request is counted for', () => {
			const start = '2026-01-01';
			const end = (days: number) =>
				new Date(Date.parse(start) + (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

			expect(refusalOf(() => count({ start, end: end(MAX_COUNTED_DAYS) }))).toBeUndefined();
			expect(refusalOf(() => count({ start, end: end(MAX_COUNTED_DAYS + 1) }))?.code).toBe(
				'TIME_OFF_RANGE_TOO_LONG'
			);
			// Hours are measured in the days they touch, not in rounds of 24 hours.
			expect(
				refusalOf(() => countHours(`${start}T09:00:00Z`, `${end(MAX_COUNTED_DAYS)}T16:00:00Z`))
			).toBeUndefined();
			expect(
				refusalOf(() => countHours(`${start}T09:00:00Z`, `${end(MAX_COUNTED_DAYS + 1)}T08:00:00Z`))?.code
			).toBe('TIME_OFF_RANGE_TOO_LONG');
			expect(refusalOf(() => countHours('2026-01-01T09:00:00Z', '2126-01-01T09:00:00Z'))?.code).toBe(
				'TIME_OFF_RANGE_TOO_LONG'
			);
		});
	});
});
