import {
	IRecurrenceRule,
	RECURRENCE_LAST_DAY_OF_MONTH,
	RECURRENCE_LAST_WEEKDAY_OF_MONTH,
	RecurrenceFrequency,
	WeekDaysEnum
} from '@gauzy/contracts';
import {
	addDaysToDay,
	daysBetween,
	lastOccurrenceIndexOnOrBefore,
	nextOccurrences,
	occurrenceAt,
	occurrencesBetween,
	recurrencePeriodAt,
	recurrenceRuleProblem
} from './recurrence.rules';

const { MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY, SATURDAY, SUNDAY } = WeekDaysEnum;
const { DAILY, WEEKLY, MONTHLY, QUARTERLY, HALF_YEARLY, YEARLY } = RecurrenceFrequency;

const MONTHS_PER_STEP = { [MONTHLY]: 1, [QUARTERLY]: 3, [HALF_YEARLY]: 6, [YEARLY]: 12 };

/** The weekday of a day, read from the platform's own calendar. */
function weekdayOf(day: string): string {
	return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(day)).toUpperCase();
}

/** Whether a rule with one of the new members comes to a day, asked of that day alone: nothing is counted. */
function comesTo(rule: IRecurrenceRule, day: string): boolean {
	const interval = rule.interval ?? 1;
	if (rule.weekdays) {
		let weekStart = rule.startOn;
		while (weekdayOf(weekStart) !== (rule.startWeekOn ?? MONDAY)) {
			weekStart = addDaysToDay(weekStart, -1);
		}
		const weeks = Math.floor(daysBetween(weekStart, day) / 7);
		return weeks % interval === 0 && rule.weekdays.includes(weekdayOf(day) as WeekDaysEnum);
	}
	const [year, month, dayOfMonth] = day.split('-').map(Number);
	const [startYear, startMonth, startDayOfMonth] = rule.startOn.split('-').map(Number);
	const months = (year - startYear) * 12 + month - startMonth;
	if (months % (interval * MONTHS_PER_STEP[rule.frequency]) !== 0) {
		return false;
	}
	if (rule.weekdayOfMonth) {
		const { weekday, position } = rule.weekdayOfMonth;
		const isLast = addDaysToDay(day, 7).slice(0, 7) !== day.slice(0, 7);
		const isPosition =
			position === RECURRENCE_LAST_WEEKDAY_OF_MONTH ? isLast : Math.ceil(dayOfMonth / 7) === position;
		return weekdayOf(day) === weekday && isPosition;
	}
	return dayOfMonth === (rule.dayOfMonth ?? startDayOfMonth);
}

/** The days of a rule from its start through `untilDay`, found by asking every day. */
function daysByAskingEachDay(rule: IRecurrenceRule, untilDay: string): string[] {
	const days: string[] = [];
	for (let day = rule.startOn; day <= untilDay; day = addDaysToDay(day, 1)) {
		if (comesTo(rule, day)) {
			days.push(day);
		}
	}
	return days;
}

const RULES: Array<[string, IRecurrenceRule]> = [
	[
		'on Monday, Wednesday and Friday',
		{ frequency: WEEKLY, startOn: '2026-01-07', weekdays: [FRIDAY, MONDAY, WEDNESDAY] }
	],
	['on Tuesday, from a Saturday', { frequency: WEEKLY, startOn: '2026-01-10', weekdays: [TUESDAY] }],
	[
		'every two weeks on Sunday and Monday, the week starting on Monday',
		{ frequency: WEEKLY, interval: 2, startOn: '2026-01-08', weekdays: [SUNDAY, MONDAY] }
	],
	[
		'every two weeks on Sunday and Monday, the week starting on Sunday',
		{ frequency: WEEKLY, interval: 2, startOn: '2026-01-08', weekdays: [SUNDAY, MONDAY], startWeekOn: SUNDAY }
	],
	[
		'every five weeks on every weekday, the week starting on Saturday',
		{
			frequency: WEEKLY,
			interval: 5,
			startOn: '2026-01-14',
			weekdays: [MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY, SATURDAY, SUNDAY],
			startWeekOn: SATURDAY
		}
	],
	...[1, 2, 3, 4, 5, RECURRENCE_LAST_WEEKDAY_OF_MONTH].map((position): [string, IRecurrenceRule] => [
		`every month on Friday number ${position}`,
		{ frequency: MONTHLY, startOn: '2026-01-15', weekdayOfMonth: { weekday: FRIDAY, position } }
	]),
	[
		'every two months on the fifth Monday',
		{ frequency: MONTHLY, interval: 2, startOn: '2026-01-31', weekdayOfMonth: { weekday: MONDAY, position: 5 } }
	],
	[
		'every quarter on the last Sunday',
		{
			frequency: QUARTERLY,
			startOn: '2026-02-23',
			weekdayOfMonth: { weekday: SUNDAY, position: RECURRENCE_LAST_WEEKDAY_OF_MONTH }
		}
	],
	[
		'every year on the fourth Thursday of November',
		{ frequency: YEARLY, startOn: '2026-11-01', weekdayOfMonth: { weekday: THURSDAY, position: 4 } }
	],
	[
		'every year on the fifth Sunday of February, which only some leap years have',
		{ frequency: YEARLY, startOn: '2026-02-01', weekdayOfMonth: { weekday: SUNDAY, position: 5 } }
	],
	['every month that has a 31st', { frequency: MONTHLY, startOn: '2026-01-31', skipMissingDay: true }],
	[
		'every month that has a 30th, from after it',
		{ frequency: MONTHLY, startOn: '2026-01-31', dayOfMonth: 30, skipMissingDay: true }
	],
	['every half year that has a 31st', { frequency: HALF_YEARLY, startOn: '2026-08-31', skipMissingDay: true }],
	['every leap day', { frequency: YEARLY, startOn: '2024-02-29', skipMissingDay: true }]
];

describe('recurrence rules on weekdays and on days some months lack', () => {
	const LAST_DAY = '2034-12-31';

	describe.each(RULES)('%s', (_name, rule) => {
		const expected = daysByAskingEachDay(rule, LAST_DAY);

		it('lists the days that asking every day of the calendar finds', () => {
			expect(expected.length).toBeGreaterThan(0);
			expect(occurrencesBetween(rule, '2020-01-01', LAST_DAY)).toEqual(expected);
		});

		it('ranks them one by one', () => {
			expect(expected.map((_day, index) => occurrenceAt(rule, index))).toEqual(expected);
			expect(occurrenceAt(rule, -1)).toBeNull();
		});

		it('finds the last one on or before every day, and the next ones after it', () => {
			for (let day = addDaysToDay(rule.startOn, -10); day <= '2028-12-31'; day = addDaysToDay(day, 1)) {
				const passed = expected.filter((occurrence) => occurrence <= day).length;

				expect([day, lastOccurrenceIndexOnOrBefore(rule, day)]).toEqual([day, passed - 1]);
				expect([day, nextOccurrences(rule, day, 1)]).toEqual([day, expected.slice(passed, passed + 1)]);
			}
		});

		it('runs each period to the day before the next occurrence', () => {
			expected.slice(1, 6).forEach((runDay, index) => {
				expect(recurrencePeriodAt(rule, index)).toEqual({
					index,
					startDay: expected[index],
					endDay: addDaysToDay(runDay, -1),
					runDay
				});
			});
		});
	});

	it('takes the last Friday of each month', () => {
		const rule = {
			frequency: MONTHLY,
			startOn: '2026-01-01',
			weekdayOfMonth: { weekday: FRIDAY, position: RECURRENCE_LAST_WEEKDAY_OF_MONTH }
		};

		expect(nextOccurrences(rule, '2025-12-31', 6)).toEqual([
			'2026-01-30',
			'2026-02-27',
			'2026-03-27',
			'2026-04-24',
			'2026-05-29',
			'2026-06-26'
		]);
	});

	it('leaves out the months without a fifth Monday, and does not count them', () => {
		const rule = {
			frequency: MONTHLY,
			startOn: '2026-01-01',
			weekdayOfMonth: { weekday: MONDAY, position: 5 },
			maxOccurrences: 4
		};

		expect(occurrencesBetween(rule, '2026-01-01', '2030-01-01')).toEqual([
			'2026-03-30',
			'2026-06-29',
			'2026-08-31',
			'2026-11-30'
		]);
	});

	it('leaves out the months without a 31st only when it is told to', () => {
		const rule = { frequency: MONTHLY, startOn: '2026-01-31' };

		expect(nextOccurrences({ ...rule, skipMissingDay: true }, '2026-01-01', 4)).toEqual([
			'2026-01-31',
			'2026-03-31',
			'2026-05-31',
			'2026-07-31'
		]);
		expect(nextOccurrences(rule, '2026-01-01', 4)).toEqual([
			'2026-01-31',
			'2026-02-28',
			'2026-03-31',
			'2026-04-30'
		]);
	});

	it('waits for the next leap year, over the century that has none', () => {
		const rule = { frequency: YEARLY, startOn: '2092-02-29', skipMissingDay: true };

		expect(nextOccurrences(rule, '2092-01-01', 3)).toEqual(['2092-02-29', '2096-02-29', '2104-02-29']);
	});

	it('takes a weekday once, however often the list names it', () => {
		const rule = { frequency: WEEKLY, startOn: '2026-01-05', weekdays: [MONDAY, MONDAY], maxOccurrences: 2 };

		expect(occurrencesBetween(rule, '2026-01-01', '2026-12-31')).toEqual(['2026-01-05', '2026-01-12']);
	});

	describe('skipped days', () => {
		const rule = {
			frequency: WEEKLY,
			startOn: '2026-01-05',
			weekdays: [MONDAY, THURSDAY],
			skipDates: ['2026-01-08', '2026-01-09', '2026-01-15'],
			maxOccurrences: 6
		};

		it('leaves them out of the lists, and counts them as the occurrences they were', () => {
			const days = ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-22'];

			expect(occurrencesBetween(rule, '2026-01-01', '2026-12-31')).toEqual(days);
			expect(nextOccurrences(rule, '2026-01-05', 10)).toEqual(days.slice(1));
		});

		it('keeps their rank', () => {
			expect(occurrenceAt(rule, 1)).toBe('2026-01-08');
			expect(lastOccurrenceIndexOnOrBefore(rule, '2026-01-12')).toBe(2);
		});
	});

	it('ends when the day a rule asks for never comes', () => {
		const rule = { frequency: YEARLY, startOn: '2026-02-01', dayOfMonth: 30, skipMissingDay: true };

		expect(nextOccurrences(rule, '2026-01-01', 1)).toEqual([]);
		expect(occurrenceAt(rule, 0)).toBeNull();
		expect(lastOccurrenceIndexOnOrBefore(rule, '2099-12-31')).toBe(-1);
		expect(() => recurrencePeriodAt(rule, 0)).toThrow(RangeError);
	});

	describe('the last year a day can name', () => {
		const shapes: Array<[string, IRecurrenceRule]> = [
			['days', { frequency: DAILY, startOn: '2026-01-05' }],
			['weeks', { frequency: WEEKLY, startOn: '2026-01-05' }],
			['weeks on a weekday', { frequency: WEEKLY, startOn: '2026-01-05', weekdays: [MONDAY] }],
			['months', { frequency: MONTHLY, startOn: '2026-01-05' }],
			['months that have a 31st', { frequency: MONTHLY, startOn: '2026-01-31', skipMissingDay: true }],
			[
				'months with a weekday',
				{ frequency: MONTHLY, startOn: '2026-01-05', weekdayOfMonth: { weekday: MONDAY, position: 1 } }
			],
			['years', { frequency: YEARLY, startOn: '2026-01-05' }]
		];

		it.each(shapes)('comes before the second occurrence of a rule with a very long step in %s', (_name, rule) => {
			for (const interval of [10_000_000, Number.MAX_SAFE_INTEGER]) {
				const once = { ...rule, interval };

				expect(occurrencesBetween(once, '2026-01-01', '9999-12-31')).toEqual([rule.startOn]);
				expect(nextOccurrences(once, rule.startOn, 1)).toEqual([]);
				expect(occurrenceAt(once, 1)).toBeNull();
				expect(lastOccurrenceIndexOnOrBefore(once, '9999-12-31')).toBe(0);
				expect(() => recurrencePeriodAt(once, 0)).toThrow(/never comes/);
			}
		});

		it.each<[string, IRecurrenceRule, string[]]>([
			['day', { frequency: DAILY, startOn: '9999-12-30' }, ['9999-12-30', '9999-12-31']],
			['week', { frequency: WEEKLY, startOn: '9999-12-20', weekdays: [MONDAY] }, ['9999-12-20', '9999-12-27']],
			['month', { frequency: MONTHLY, startOn: '9999-11-30' }, ['9999-11-30', '9999-12-30']],
			['month, none of them', { frequency: MONTHLY, startOn: '9999-12-31', dayOfMonth: 1 }, []]
		])('ends a rule of every %s', (_name, rule, days) => {
			expect(occurrencesBetween(rule, '9999-01-01', '9999-12-31')).toEqual(days);
			expect(nextOccurrences(rule, '9999-01-01', 10)).toEqual(days);
			expect(lastOccurrenceIndexOnOrBefore(rule, '9999-12-31')).toBe(days.length - 1);
		});
	});

	it.each<[string, IRecurrenceRule]>([
		['every day', { frequency: DAILY, startOn: '0100-01-01' }],
		['every week', { frequency: WEEKLY, startOn: '0100-01-01' }],
		['on a list of weekdays', { frequency: WEEKLY, startOn: '0100-01-01', weekdays: [FRIDAY] }],
		['every month', { frequency: MONTHLY, startOn: '0100-01-01' }],
		[
			'on a weekday of the month',
			{ frequency: MONTHLY, startOn: '0100-01-01', weekdayOfMonth: { weekday: FRIDAY, position: 1 } }
		]
	])('has its first occurrence on the first day of the year 100, %s', (_name, rule) => {
		expect(weekdayOf('0100-01-01')).toBe(FRIDAY);
		expect(occurrenceAt(rule, 0)).toBe('0100-01-01');
		expect(occurrencesBetween(rule, '0100-01-01', '0100-01-01')).toEqual(['0100-01-01']);
		expect(nextOccurrences(rule, '0099-12-31', 1)).toEqual(['0100-01-01']);
	});

	it('counts days across the start of the year 100, and starts no rule before it', () => {
		expect(addDaysToDay('0100-01-01', -1)).toBe('0099-12-31');
		expect(addDaysToDay('0099-12-31', 1)).toBe('0100-01-01');
		expect(daysBetween('0099-12-30', '0100-01-01')).toBe(2);
		expect(recurrenceRuleProblem({ frequency: DAILY, startOn: '0099-12-31' })).toMatch(/start day is not a day/);
	});

	it.each<[string, Partial<IRecurrenceRule>, RegExp]>([
		['an empty list of weekdays', { frequency: WEEKLY, weekdays: [] }, /at least one weekday/],
		['a weekday that is undefined', { frequency: WEEKLY, weekdays: [undefined] }, /Unknown weekday: undefined/],
		['a hole in the list of weekdays', { frequency: WEEKLY, weekdays: new Array(1) }, /Unknown weekday: undefined/],
		[
			'an unknown weekday',
			{ frequency: WEEKLY, weekdays: [MONDAY, 'SOMEDAY' as WeekDaysEnum] },
			/Unknown weekday: SOMEDAY/
		],
		['a list of weekdays every day', { frequency: DAILY, weekdays: [MONDAY] }, /for a weekly rule/],
		['a list of weekdays every month', { weekdays: [MONDAY] }, /for a weekly rule/],
		['a week that starts on no weekday', { startWeekOn: 'SOMEDAY' as WeekDaysEnum }, /Unknown weekday: SOMEDAY/],
		[
			'a weekday of the month every week',
			{ frequency: WEEKLY, weekdayOfMonth: { weekday: MONDAY, position: 1 } },
			/for a month-based rule/
		],
		[
			'a weekday and a day of the month',
			{ dayOfMonth: RECURRENCE_LAST_DAY_OF_MONTH, weekdayOfMonth: { weekday: MONDAY, position: 1 } },
			/not both/
		],
		[
			'an unknown weekday of the month',
			{ weekdayOfMonth: { weekday: 'SOMEDAY' as WeekDaysEnum, position: 1 } },
			/Unknown weekday: SOMEDAY/
		],
		...[0, 6, -2, 1.5].map((position): [string, Partial<IRecurrenceRule>, RegExp] => [
			`the weekday number ${position} of the month`,
			{ weekdayOfMonth: { weekday: MONDAY, position } },
			/position of a weekday/
		]),
		['a skipped day that is not a day', { skipDates: ['2026-02-28', '2026-02-30'] }, /skipped day/],
		['a hole in the list of skipped days', { skipDates: new Array(1) }, /skipped day/]
	])('refuses %s', (_name, change, problem) => {
		const rule = { frequency: MONTHLY, startOn: '2026-01-31', ...change } as IRecurrenceRule;

		expect(recurrenceRuleProblem(rule)).toMatch(problem);
		expect(() => occurrencesBetween(rule, '2026-01-01', '2026-12-31')).toThrow(RangeError);
	});

	it('reads a member that is null as one that is left out', () => {
		const rule = { frequency: WEEKLY, startOn: '2026-01-07' };
		const withNulls = {
			...rule,
			weekdays: null,
			weekdayOfMonth: null,
			startWeekOn: null,
			skipMissingDay: null,
			skipDates: null
		};

		expect(recurrenceRuleProblem(withNulls)).toBeNull();
		expect(nextOccurrences(withNulls, '2026-01-01', 5)).toEqual(nextOccurrences(rule, '2026-01-01', 5));
	});
});
