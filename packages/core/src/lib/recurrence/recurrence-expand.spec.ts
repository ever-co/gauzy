// cspell:ignore Nuuk
import {
	IRecurrenceClock,
	IRecurrenceInstant,
	IRecurrenceRule,
	RECURRENCE_LAST_DAY_OF_MONTH,
	RECURRENCE_LAST_WEEKDAY_OF_MONTH,
	RecurrenceFrequency,
	WeekDaysEnum
} from '@gauzy/contracts';
import { addDaysToDay, occurrencesBetween } from './recurrence.rules';
import { expandRecurrence, recurrenceInstantOn, recurrenceSeriesProblem, splitRecurrence } from './recurrence-expand';

const { MONDAY, TUESDAY, THURSDAY, FRIDAY, SUNDAY } = WeekDaysEnum;
const { DAILY, WEEKLY, MONTHLY, QUARTERLY, YEARLY } = RecurrenceFrequency;

const NEW_YORK = 'America/New_York';
const BERLIN = 'Europe/Berlin';
const SYDNEY = 'Australia/Sydney';

/** The day and the time on the clocks of a zone, read with the platform's own time zones. */
function localOf(instant: Date, timeZone: string): string {
	const parts = new Intl.DateTimeFormat('en-GB', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	}).formatToParts(instant);
	const partOf = (type: string) => parts.find((part) => part.type === type).value;
	return `${partOf('year')}-${partOf('month')}-${partOf('day')} ${partOf('hour')}:${partOf('minute')}`;
}

function startsOf(occurrences: IRecurrenceInstant[]): string[] {
	return occurrences.map(({ startAt }) => startAt.toISOString());
}

/** Rules of every shape, each with occurrences on both sides of the offset changes of 2026 and 2027. */
const RULES: Array<[string, IRecurrenceRule]> = [
	['every day', { frequency: DAILY, startOn: '2026-01-01' }],
	['every 3 days, 200 times', { frequency: DAILY, interval: 3, startOn: '2026-01-01', maxOccurrences: 200 }],
	['every week', { frequency: WEEKLY, startOn: '2026-01-04' }],
	[
		'every two weeks on Sunday, Tuesday and Thursday',
		{ frequency: WEEKLY, interval: 2, startOn: '2026-01-06', weekdays: [THURSDAY, TUESDAY, SUNDAY] }
	],
	[
		'the same with weeks from Sunday, until a day, without some days',
		{
			frequency: WEEKLY,
			interval: 2,
			startOn: '2026-01-06',
			weekdays: [THURSDAY, TUESDAY, SUNDAY],
			startWeekOn: SUNDAY,
			endOn: '2027-06-30',
			skipDates: ['2026-01-06', '2026-01-22', '2026-03-29', '2026-10-25']
		}
	],
	['every month from the 31st', { frequency: MONTHLY, startOn: '2026-01-31' }],
	['every month that has a 31st', { frequency: MONTHLY, startOn: '2026-01-31', skipMissingDay: true }],
	[
		'every month on its last day, 10 times',
		{ frequency: MONTHLY, startOn: '2026-02-10', dayOfMonth: RECURRENCE_LAST_DAY_OF_MONTH, maxOccurrences: 10 }
	],
	[
		'every month on the last Friday',
		{
			frequency: MONTHLY,
			startOn: '2026-01-01',
			weekdayOfMonth: { weekday: FRIDAY, position: RECURRENCE_LAST_WEEKDAY_OF_MONTH }
		}
	],
	[
		'every month with a fifth Monday, 6 times without one of them',
		{
			frequency: MONTHLY,
			startOn: '2026-01-01',
			weekdayOfMonth: { weekday: MONDAY, position: 5 },
			maxOccurrences: 6,
			skipDates: ['2026-08-31']
		}
	],
	['every quarter from the 30th', { frequency: QUARTERLY, startOn: '2025-11-30' }],
	['every year from a leap day', { frequency: YEARLY, startOn: '2024-02-29' }]
];

describe('expanding a recurrence in a time zone', () => {
	const FROM = new Date('2025-12-01T00:00:00Z');
	const TO = new Date('2028-01-01T00:00:00Z');

	describe.each([NEW_YORK, BERLIN, SYDNEY])('in %s', (timeZone) => {
		const midnight = { time: '00:00', timeZone };
		const firstMidnight = recurrenceInstantOn('2025-12-01', midnight);
		const lastMidnight = recurrenceInstantOn('2028-01-01', midnight);

		it.each(RULES)('keeps the time on the clock over the offset changes: %s', (_name, rule) => {
			const occurrences = expandRecurrence(rule, { time: '09:15', timeZone }, firstMidnight, lastMidnight);
			const days = occurrencesBetween(rule, '2025-12-01', '2027-12-31');

			expect(days.length).toBeGreaterThan(1);
			expect(occurrences.map(({ day }) => day)).toEqual(days);
			expect(occurrences.map(({ startAt }) => localOf(startAt, timeZone))).toEqual(
				days.map((day) => `${day} 09:15`)
			);
		});

		it('has two offsets in a year, so the hour in UTC does change', () => {
			const rule = { frequency: DAILY, startOn: '2026-01-01' };
			const occurrences = expandRecurrence(rule, { time: '09:15', timeZone }, FROM, TO);

			expect(new Set(occurrences.map(({ startAt }) => startAt.getUTCHours())).size).toBe(2);
		});

		it('neither repeats nor loses an occurrence between windows that follow each other', () => {
			const clock = { time: '02:30', timeZone };
			const rule = { frequency: DAILY, startOn: '2026-01-01' };
			const whole = expandRecurrence(rule, clock, FROM, TO);
			// Windows of 37 hours end at every hour of the day; the last list of ends is the occurrences themselves.
			const everyFewHours: Date[] = [];
			for (let end = FROM.getTime(); end < TO.getTime(); end += 37 * 60 * 60 * 1000) {
				everyFewHours.push(new Date(end));
			}
			for (const starts of [everyFewHours, [FROM, ...whole.map(({ startAt }) => startAt)]]) {
				const pieces = starts.flatMap((from, index) =>
					expandRecurrence(rule, clock, from, starts[index + 1] ?? TO)
				);

				expect(startsOf(pieces)).toEqual(startsOf(whole));
			}
		});
	});

	describe('at a time the offset change touches', () => {
		it.each<[string, string, string, string, string]>([
			[NEW_YORK, '2026-03-08', '02:30', '2026-03-08T07:30:00.000Z', '2026-03-08 03:30'],
			[BERLIN, '2026-03-29', '02:30', '2026-03-29T01:30:00.000Z', '2026-03-29 03:30'],
			['Africa/Cairo', '2026-04-24', '00:00', '2026-04-23T22:00:00.000Z', '2026-04-24 01:00'],
			['Australia/Lord_Howe', '2026-10-04', '02:15', '2026-10-03T15:45:00.000Z', '2026-10-04 02:45']
		])('moves a time the clocks of %s jump over on %s by the jump', (timeZone, day, time, startAt, local) => {
			const instant = recurrenceInstantOn(day, { time, timeZone });

			expect(instant.toISOString()).toBe(startAt);
			expect(localOf(instant, timeZone)).toBe(local);
		});

		it.each<[string, string, string, string]>([
			[NEW_YORK, '2026-11-01', '01:30', '2026-11-01T05:30:00.000Z'],
			[BERLIN, '2026-10-25', '02:30', '2026-10-25T00:30:00.000Z']
		])('takes the first of a time that comes twice in %s on %s', (timeZone, day, time, startAt) => {
			expect(recurrenceInstantOn(day, { time, timeZone }).toISOString()).toBe(startAt);
		});

		it('finds an occurrence the jump moves into the next day', () => {
			// The clocks of Nuuk go from 23:00 on 28 March 2026 to midnight.
			const rule = { frequency: WEEKLY, startOn: '2026-03-21' };
			const clock = { time: '23:30', timeZone: 'America/Nuuk' };
			const occurrences = expandRecurrence(
				rule,
				clock,
				new Date('2026-03-29T01:00:00Z'),
				new Date('2026-03-29T02:00:00Z')
			);

			expect(occurrences).toEqual([{ day: '2026-03-28', startAt: new Date('2026-03-29T01:30:00Z') }]);
		});
	});

	it('reads the days of the rule in the zone, not in UTC', () => {
		const rule = { frequency: DAILY, startOn: '2026-01-01', endOn: '2026-01-02' };
		const from = new Date('2025-12-01T00:00:00Z');
		const to = new Date('2026-02-01T00:00:00Z');

		expect(startsOf(expandRecurrence(rule, { time: '08:00', timeZone: 'Asia/Tokyo' }, from, to))).toEqual([
			'2025-12-31T23:00:00.000Z',
			'2026-01-01T23:00:00.000Z'
		]);
		expect(startsOf(expandRecurrence(rule, { time: '20:00:30', timeZone: NEW_YORK }, from, to))).toEqual([
			'2026-01-02T01:00:30.000Z',
			'2026-01-03T01:00:30.000Z'
		]);
	});

	it('honors the count from the start of the series, whatever the window', () => {
		const rule = { frequency: WEEKLY, startOn: '2026-03-02', weekdays: [MONDAY, THURSDAY], maxOccurrences: 8 };
		const clock = { time: '10:00', timeZone: BERLIN };
		const late = expandRecurrence(rule, clock, new Date('2026-03-20T00:00:00Z'), new Date('2027-01-01T00:00:00Z'));

		expect(late.map(({ day }) => day)).toEqual(['2026-03-23', '2026-03-26']);
	});

	it('expands a rule with a very long step like any other that can be kept', () => {
		const rule = { frequency: DAILY, interval: 100_000_000, startOn: '2026-01-05' };
		const clock = { time: '09:00', timeZone: BERLIN };

		expect(recurrenceSeriesProblem(rule)).toBeNull();
		expect(startsOf(expandRecurrence(rule, clock, FROM, TO))).toEqual(['2026-01-05T08:00:00.000Z']);
	});

	it('finds an occurrence on the first day of the year 100', () => {
		const clock = { time: '00:00', timeZone: 'UTC' };
		const [from, to] = [new Date('0100-01-01T00:00:00Z'), new Date('0100-01-02T00:00:00Z')];

		for (const rule of [
			{ frequency: DAILY, startOn: '0100-01-01' },
			{ frequency: WEEKLY, startOn: '0100-01-01', weekdays: [FRIDAY], maxOccurrences: 1 }
		]) {
			expect(recurrenceSeriesProblem(rule)).toBeNull();
			expect(expandRecurrence(rule, clock, from, to)).toEqual([{ day: '0100-01-01', startAt: from }]);
		}
	});

	it('answers nothing for a window that is empty, ends before it starts, or is before the series', () => {
		const rule = { frequency: DAILY, startOn: '2026-01-10' };
		const clock = { time: '00:00', timeZone: 'UTC' };
		const day = new Date('2026-01-12T00:00:00Z');

		expect(expandRecurrence(rule, clock, day, day)).toEqual([]);
		expect(expandRecurrence(rule, clock, day, new Date('2026-01-11T00:00:00Z'))).toEqual([]);
		expect(expandRecurrence(rule, clock, new Date(0), new Date('2026-01-10T00:00:00Z'))).toEqual([]);
	});

	it.each<[string, Partial<IRecurrenceRule>, Partial<IRecurrenceClock>, Date, RegExp]>([
		['an empty list of weekdays', { weekdays: [] }, {}, TO, /at least one weekday/],
		['an unknown time zone', {}, { timeZone: 'Mars/Olympus_Mons' }, TO, /Unknown time zone: Mars/],
		['no time zone', {}, { timeZone: undefined }, TO, /Unknown time zone/],
		['a time that is not one', {}, { time: '24:00' }, TO, /HH:mm/],
		['a time with an offset', {}, { time: '09:00+02:00' }, TO, /HH:mm/],
		['a window without an end', {}, {}, new Date(Number.NaN), /window/]
	])('refuses %s', (_name, ruleChange, clockChange, to, problem) => {
		const rule = { frequency: WEEKLY, startOn: '2026-01-05', ...ruleChange };
		const clock = { time: '09:00', timeZone: BERLIN, ...clockChange };

		expect(() => expandRecurrence(rule, clock, FROM, to)).toThrow(RangeError);
		expect(() => expandRecurrence(rule, clock, FROM, to)).toThrow(problem);
	});

	it('refuses the instant of a day that does not exist', () => {
		expect(() => recurrenceInstantOn('2026-02-30', { time: '09:00', timeZone: BERLIN })).toThrow(RangeError);
	});
});

describe('a rule that can be kept as a series', () => {
	it.each(RULES)('accepts %s', (_name, rule) => {
		expect(recurrenceSeriesProblem(rule)).toBeNull();
	});

	it.each<[string, IRecurrenceRule, RegExp]>([
		['cannot be counted', { frequency: WEEKLY, startOn: '2026-01-05', weekdays: [] }, /at least one weekday/],
		['ends before it starts', { frequency: DAILY, startOn: '2026-01-05', endOn: '2026-01-04' }, /no occurrence/],
		[
			'ends before its first weekday',
			{ frequency: WEEKLY, startOn: '2026-01-06', endOn: '2026-01-11', weekdays: [MONDAY] },
			/no occurrence/
		],
		['happens no time', { frequency: DAILY, startOn: '2026-01-05', maxOccurrences: 0 }, /no occurrence/],
		[
			'skips every occurrence',
			{ frequency: DAILY, startOn: '2026-01-05', maxOccurrences: 2, skipDates: ['2026-01-06', '2026-01-05'] },
			/no occurrence/
		],
		[
			'asks for a day that never comes',
			{ frequency: YEARLY, startOn: '2026-04-01', dayOfMonth: 31, skipMissingDay: true },
			/no occurrence/
		]
	])('refuses one that %s', (_name, rule, problem) => {
		expect(recurrenceSeriesProblem(rule)).toMatch(problem);
	});
});

describe('splitting a series', () => {
	const FIRST_DAY = '2020-01-01';
	const LAST_DAY = '2028-12-31';
	const daysOf = (rule: IRecurrenceRule | null) => (rule ? occurrencesBetween(rule, FIRST_DAY, LAST_DAY) : []);

	it.each(RULES)('keeps every day, once, on the side it was on, wherever it is cut: %s', (_name, rule) => {
		const days = daysOf(rule);

		days.slice(0, 60).forEach((day, index) => {
			const { before, following } = splitRecurrence(rule, day);

			expect([day, daysOf(before)]).toEqual([day, days.slice(0, index)]);
			expect([day, daysOf(following)]).toEqual([day, days.slice(index)]);
		});
	});

	it('has nothing before the first occurrence', () => {
		const rule = { frequency: WEEKLY, startOn: '2026-01-06', weekdays: [MONDAY] };

		expect(splitRecurrence(rule, '2026-01-12')).toEqual({
			before: null,
			following: { ...rule, startOn: '2026-01-12' }
		});
	});

	it('has nothing before the cut when every earlier occurrence is skipped', () => {
		const rule = {
			frequency: WEEKLY,
			startOn: '2026-01-05',
			maxOccurrences: 5,
			skipDates: ['2026-01-05', '2026-01-12', '2026-02-02']
		};

		expect(splitRecurrence(rule, '2026-01-19')).toEqual({
			before: null,
			following: { frequency: WEEKLY, startOn: '2026-01-19', maxOccurrences: 3, skipDates: ['2026-02-02'] }
		});
	});

	it('shares the count and the skipped days between the parts', () => {
		const rule = {
			frequency: WEEKLY,
			startOn: '2026-01-05',
			maxOccurrences: 10,
			skipDates: ['2026-01-12', '2026-02-02']
		};

		expect(splitRecurrence(rule, '2026-01-26')).toEqual({
			before: {
				frequency: WEEKLY,
				startOn: '2026-01-05',
				endOn: '2026-01-25',
				maxOccurrences: null,
				skipDates: ['2026-01-12']
			},
			following: { frequency: WEEKLY, startOn: '2026-01-26', maxOccurrences: 7, skipDates: ['2026-02-02'] }
		});
	});

	it('goes on with the 31st after a cut in a shorter month', () => {
		const { following } = splitRecurrence({ frequency: MONTHLY, startOn: '2026-01-31' }, '2026-02-28');

		expect(following).toEqual({ frequency: MONTHLY, startOn: '2026-02-28', dayOfMonth: 31 });
		expect(occurrencesBetween(following, '2026-01-01', '2026-05-01')).toEqual([
			'2026-02-28',
			'2026-03-31',
			'2026-04-30'
		]);
	});

	it('leaves the rule it was given as it was', () => {
		const rule = { frequency: DAILY, startOn: '2026-01-05', maxOccurrences: 9, skipDates: ['2026-01-06'] };
		const copy = structuredClone(rule);

		splitRecurrence(rule, '2026-01-08');

		expect(rule).toEqual(copy);
	});

	it.each<[string, string]>([
		['a day between two occurrences', '2026-01-13'],
		['a skipped day', '2026-01-19'],
		['a day after the end', addDaysToDay('2026-02-23', 7)],
		['something that is not a day', 'soon']
	])('refuses %s', (_name, day) => {
		const rule = { frequency: WEEKLY, startOn: '2026-01-05', endOn: '2026-02-23', skipDates: ['2026-01-19'] };

		expect(() => splitRecurrence(rule, day)).toThrow(/no occurrence on/);
	});
});
