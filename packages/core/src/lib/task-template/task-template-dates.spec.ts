import { ITaskTemplateWorkingCalendar } from '@gauzy/contracts';
import {
	calendarDayIn,
	calendarDaysBetween,
	MAX_CALENDAR_DAYS_SCANNED,
	MAX_NON_WORKING_DAYS_IN_A_ROW,
	OfficialHolidayWorkingCalendar,
	startOfCalendarDay,
	WorkingDayLine,
	workingDaySpanOf
} from './task-template-dates';
import { TASK_TEMPLATE_MAX_WORKING_DAYS } from './task-template-plan';

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;

/** A calendar where every day the predicate names is off, recording the windows it was asked for. */
function calendarOff(isOff: (day: string) => boolean) {
	const windows: Array<[string, string]> = [];
	const calendar: ITaskTemplateWorkingCalendar = {
		nonWorkingDays: async (from, to) => {
			windows.push([from, to]);
			const days: string[] = [];
			for (
				let day = new Date(`${from}T00:00:00Z`);
				day <= new Date(`${to}T00:00:00Z`);
				day.setUTCDate(day.getUTCDate() + 1)
			) {
				const text = day.toISOString().slice(0, 10);
				if (isOff(text)) {
					days.push(text);
				}
			}
			return days;
		}
	};
	return { calendar, windows };
}

function dayNumberOf(day: string): number {
	return Date.parse(`${day}T00:00:00Z`) / DAY_IN_MILLISECONDS;
}

function isWeekend(day: string): boolean {
	const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
	return weekday === 0 || weekday === 6;
}

/** How many calendar days the windows a calendar was asked for hold together. */
function calendarDaysOf(windows: ReadonlyArray<[string, string]>): number {
	return windows.reduce((total, [from, to]) => total + dayNumberOf(to) - dayNumberOf(from) + 1, 0);
}

describe('workingDaySpanOf', () => {
	it('starts at the offset and lasts the duration, a milestone on one day', () => {
		expect(workingDaySpanOf({ offsetDays: 2, durationDays: 3 })).toEqual({ start: 2, end: 4 });
		expect(workingDaySpanOf({ offsetDays: -2, durationDays: 3 })).toEqual({ start: -2, end: 0 });
		expect(workingDaySpanOf({ offsetDays: 5, durationDays: 0 })).toEqual({ start: 5, end: 5 });
	});
});

describe('WorkingDayLine', () => {
	it('counts forward from the anchor and back from the day before it', async () => {
		// Every day works.
		const { calendar } = calendarOff(() => false);
		const line = new WorkingDayLine('2026-12-01', calendar);

		await line.load([{ start: -2, end: 2 }]);

		expect([-2, -1, 0, 1, 2].map((index) => line.dayAt(index))).toEqual([
			'2026-11-29',
			'2026-11-30',
			'2026-12-01',
			'2026-12-02',
			'2026-12-03'
		]);
	});

	it('reads further windows when one does not hold enough working days', async () => {
		// Only the 1st of each month works.
		const { calendar, windows } = calendarOff((day) => !day.endsWith('-01'));
		const line = new WorkingDayLine('2026-01-01', calendar);

		await line.load([{ start: 0, end: 3 }]);

		expect([0, 1, 2, 3].map((index) => line.dayAt(index))).toEqual([
			'2026-01-01',
			'2026-02-01',
			'2026-03-01',
			'2026-04-01'
		]);
		expect(windows.length).toBeGreaterThan(1);
	});

	it('stops with an error on a calendar without a working day for a year', async () => {
		const { calendar } = calendarOff(() => true);
		const line = new WorkingDayLine('2026-01-01', calendar);

		await expect(line.load([{ start: 0, end: 0 }])).rejects.toThrow(
			`no working day in ${MAX_NON_WORKING_DAYS_IN_A_ROW} days`
		);
	});

	it('stops with an error once it has read its calendar-day budget, on a calendar with one working day a year', async () => {
		// One day in 366 works.
		const { calendar, windows } = calendarOff((day) => dayNumberOf(day) % 366 !== 0);
		const line = new WorkingDayLine('2026-01-01', calendar);

		await expect(line.load([{ start: 0, end: 199 }])).rejects.toThrow(
			`within ${MAX_CALENDAR_DAYS_SCANNED} calendar days`
		);
		expect(calendarDaysOf(windows)).toBe(MAX_CALENDAR_DAYS_SCANNED);
	});

	it('reads less than half its calendar-day budget at the furthest a template reaches on a Monday to Friday calendar', async () => {
		const { calendar, windows } = calendarOff(isWeekend);
		const line = new WorkingDayLine('2026-12-01', calendar);
		const furthest = { start: -TASK_TEMPLATE_MAX_WORKING_DAYS, end: 2 * TASK_TEMPLATE_MAX_WORKING_DAYS - 1 };

		await line.load([furthest]);

		expect(isWeekend(line.dayAt(furthest.start))).toBe(false);
		expect(isWeekend(line.dayAt(furthest.end))).toBe(false);
		expect(calendarDaysOf(windows)).toBeLessThan(MAX_CALENDAR_DAYS_SCANNED / 2);
	});

	it('reads less than half its calendar-day budget for ten years of a calendar with one working day a month', async () => {
		// Only the 1st of each month works.
		const { calendar, windows } = calendarOff((day) => !day.endsWith('-01'));
		const line = new WorkingDayLine('2026-01-01', calendar);

		await line.load([{ start: 0, end: 119 }]);

		expect(line.dayAt(119)).toBe('2035-12-01');
		expect(calendarDaysOf(windows)).toBeLessThan(MAX_CALENDAR_DAYS_SCANNED / 2);
	});

	it('goes on after the days it already holds when it is loaded again with a wider span', async () => {
		// Every day works but the weekend of 5 and 6 December 2026.
		const { calendar } = calendarOff((day) => day === '2026-12-05' || day === '2026-12-06');
		const line = new WorkingDayLine('2026-12-03', calendar);

		await line.load([{ start: 0, end: 0 }]);
		await line.load([{ start: -1, end: 2 }]);
		await line.load([{ start: -2, end: 2 }]);

		expect([-2, -1, 0, 1, 2].map((index) => line.dayAt(index))).toEqual([
			'2026-12-01',
			'2026-12-02',
			'2026-12-03',
			'2026-12-04',
			'2026-12-07'
		]);
	});

	it('runs two loads called at once one after the other, so each working day is kept once', async () => {
		// Every day works.
		const { calendar, windows } = calendarOff(() => false);
		const line = new WorkingDayLine('2026-12-01', calendar);

		const first = line.load([{ start: 0, end: 0 }]);
		const second = line.load([{ start: 0, end: 1 }]);
		await second;
		await first;

		expect([0, 1].map((index) => line.dayAt(index))).toEqual(['2026-12-01', '2026-12-02']);
		expect(windows.map(([from]) => from)).toEqual(['2026-12-01', '2026-12-02']);
	});

	it('goes on with the next load after one that failed', async () => {
		const { calendar } = calendarOff(() => false);
		const failingOnce: ITaskTemplateWorkingCalendar = {
			nonWorkingDays: jest
				.fn(calendar.nonWorkingDays)
				.mockRejectedValueOnce(new Error('The holidays could not be read'))
		};
		const line = new WorkingDayLine('2026-12-01', failingOnce);

		const first = line.load([{ start: 0, end: 0 }]);
		const second = line.load([{ start: 0, end: 1 }]);

		await expect(first).rejects.toThrow('The holidays could not be read');
		await second;
		expect([0, 1].map((index) => line.dayAt(index))).toEqual(['2026-12-01', '2026-12-02']);
	});

	it('keeps the days a failed load read forward, and the next load reads only the days it still lacks', async () => {
		// Every day works; the second request, the first one back from the anchor, fails.
		const { calendar } = calendarOff(() => false);
		const nonWorkingDays = jest
			.fn(calendar.nonWorkingDays)
			.mockImplementationOnce(calendar.nonWorkingDays)
			.mockRejectedValueOnce(new Error('The holidays could not be read'));
		const line = new WorkingDayLine('2026-12-01', { nonWorkingDays });

		const first = line.load([{ start: -1, end: 1 }]);
		const second = line.load([{ start: -1, end: 2 }]);

		await expect(first).rejects.toThrow('The holidays could not be read');
		expect([0, 1].map((index) => line.dayAt(index))).toEqual(['2026-12-01', '2026-12-02']);
		await second;
		expect([-1, 0, 1, 2].map((index) => line.dayAt(index))).toEqual([
			'2026-11-30',
			'2026-12-01',
			'2026-12-02',
			'2026-12-03'
		]);
		const [forward, failedBack, ...afterFailure] = nonWorkingDays.mock.calls;
		expect(forward[0]).toBe('2026-12-01');
		expect(failedBack[1]).toBe('2026-11-30');
		const readDays = afterFailure.flatMap(([from, to]) => calendarDaysBetween(from, to));
		expect(readDays).not.toContain('2026-12-01');
		expect(readDays).not.toContain('2026-12-02');
		expect(readDays).toContain('2026-11-30');
		expect(readDays).toContain('2026-12-03');
	});

	it('refuses an index no loaded span reaches, rather than answering no day', async () => {
		const { calendar } = calendarOff(() => false);
		const line = new WorkingDayLine('2026-12-01', calendar);

		expect(() => line.dayAt(0)).toThrow(RangeError);
		await line.load([{ start: -1, end: 1 }]);

		expect(line.dayAt(1)).toBe('2026-12-02');
		expect(() => line.dayAt(2)).toThrow('working day 2 from 2026-12-01 was not loaded');
		expect(() => line.dayAt(-2)).toThrow(RangeError);
	});
});

describe('OfficialHolidayWorkingCalendar', () => {
	it('answers Saturday, Sunday and the holidays, a recurring one every year, and reads the holidays once', async () => {
		const readHolidays = jest.fn(async () => [
			{ date: '2025-12-25', isRecurring: true },
			{ date: '2026-12-31', isRecurring: false }
		]);
		const calendar = new OfficialHolidayWorkingCalendar(readHolidays);

		expect(await calendar.nonWorkingDays('2026-12-24', '2026-12-31')).toEqual([
			'2026-12-25',
			'2026-12-26',
			'2026-12-27',
			'2026-12-31'
		]);
		expect(await calendar.nonWorkingDays('2027-01-01', '2027-01-04')).toEqual(['2027-01-02', '2027-01-03']);
		expect(readHolidays).toHaveBeenCalledTimes(1);
	});
});

describe('startOfCalendarDay', () => {
	it('is midnight of the day in the zone', () => {
		expect(startOfCalendarDay('2026-12-01', 'UTC')).toEqual(new Date('2026-12-01T00:00:00.000Z'));
		expect(startOfCalendarDay('2026-12-01', 'America/New_York')).toEqual(new Date('2026-12-01T05:00:00.000Z'));
	});
});

describe('calendarDayIn', () => {
	it('keeps a day as it is written', () => {
		expect(calendarDayIn('2026-12-01', 'Asia/Tokyo')).toBe('2026-12-01');
	});

	it('reads an instant on the day it falls on in the zone, afternoon included', () => {
		expect(calendarDayIn(new Date('2026-12-01T15:00:00.000Z'), 'UTC')).toBe('2026-12-01');
		expect(calendarDayIn('2026-12-01T23:59:00.000Z', 'UTC')).toBe('2026-12-01');
		expect(calendarDayIn('2026-12-01T03:00:00.000Z', 'America/New_York')).toBe('2026-11-30');
	});

	it.each([null, undefined, '', 'not a date', '2026-02-30'])('answers no day for %p', (value) => {
		expect(calendarDayIn(value, 'UTC')).toBeNull();
	});
});
