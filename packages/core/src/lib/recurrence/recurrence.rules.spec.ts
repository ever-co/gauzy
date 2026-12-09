import { IRecurrenceRule, RECURRENCE_LAST_DAY_OF_MONTH, RecurrenceFrequency } from '@gauzy/contracts';
import {
	addDaysToDay,
	lastOccurrenceIndexOnOrBefore,
	nextOccurrences,
	occurrenceAt,
	occurrencesBetween,
	recurrencePeriodAt,
	recurrenceRuleProblem
} from './recurrence.rules';

/** Every occurrence of a rule from its start through `untilDay`, one index at a time. */
function occurrencesUntil(rule: IRecurrenceRule, untilDay: string): string[] {
	const days: string[] = [];
	let index = 0;
	let day = occurrenceAt(rule, index);
	while (day !== null && day <= untilDay) {
		days.push(day);
		index += 1;
		day = occurrenceAt(rule, index);
	}
	return days;
}

describe('recurrence rules', () => {
	describe('occurrences over two years', () => {
		it.each<[string, IRecurrenceRule, string[]]>([
			[
				'every 45 days',
				{ frequency: RecurrenceFrequency.DAILY, interval: 45, startOn: '2026-01-10' },
				[
					'2026-01-10',
					'2026-02-24',
					'2026-04-10',
					'2026-05-25',
					'2026-07-09',
					'2026-08-23',
					'2026-10-07',
					'2026-11-21',
					'2027-01-05',
					'2027-02-19',
					'2027-04-05',
					'2027-05-20',
					'2027-07-04',
					'2027-08-18',
					'2027-10-02',
					'2027-11-16',
					'2027-12-31'
				]
			],
			[
				'every 8 weeks, across both daylight saving changes',
				{ frequency: RecurrenceFrequency.WEEKLY, interval: 8, startOn: '2026-01-05' },
				[
					'2026-01-05',
					'2026-03-02',
					'2026-04-27',
					'2026-06-22',
					'2026-08-17',
					'2026-10-12',
					'2026-12-07',
					'2027-02-01',
					'2027-03-29',
					'2027-05-24',
					'2027-07-19',
					'2027-09-13',
					'2027-11-08'
				]
			],
			[
				'every two months from the 31st, without drifting',
				{ frequency: RecurrenceFrequency.MONTHLY, interval: 2, startOn: '2026-01-31' },
				[
					'2026-01-31',
					'2026-03-31',
					'2026-05-31',
					'2026-07-31',
					'2026-09-30',
					'2026-11-30',
					'2027-01-31',
					'2027-03-31',
					'2027-05-31',
					'2027-07-31',
					'2027-09-30',
					'2027-11-30'
				]
			],
			[
				'every month on its last day',
				{
					frequency: RecurrenceFrequency.MONTHLY,
					startOn: '2027-11-15',
					dayOfMonth: RECURRENCE_LAST_DAY_OF_MONTH
				},
				['2027-11-30', '2027-12-31', '2028-01-31', '2028-02-29', '2028-03-31']
			],
			[
				'every month on the 15th, starting after this month’s 15th',
				{ frequency: RecurrenceFrequency.MONTHLY, startOn: '2026-01-20', dayOfMonth: 15 },
				['2026-02-15', '2026-03-15', '2026-04-15']
			],
			[
				'every quarter from the 31st',
				{ frequency: RecurrenceFrequency.QUARTERLY, startOn: '2026-01-31' },
				[
					'2026-01-31',
					'2026-04-30',
					'2026-07-31',
					'2026-10-31',
					'2027-01-31',
					'2027-04-30',
					'2027-07-31',
					'2027-10-31'
				]
			],
			[
				'every half year on the 31st',
				{ frequency: RecurrenceFrequency.HALF_YEARLY, startOn: '2026-08-31' },
				['2026-08-31', '2027-02-28', '2027-08-31', '2028-02-29', '2028-08-31']
			],
			[
				'every year from a leap day',
				{ frequency: RecurrenceFrequency.YEARLY, startOn: '2024-02-29' },
				['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']
			]
		])('%s', (_name, rule, expected) => {
			const last = expected[expected.length - 1];

			expect(occurrencesUntil(rule, last)).toEqual(expected);
		});
	});

	describe('the last occurrence on or before a day', () => {
		const rules: Array<[string, IRecurrenceRule]> = [
			['every 3 days', { frequency: RecurrenceFrequency.DAILY, interval: 3, startOn: '2026-01-02' }],
			['every two weeks', { frequency: RecurrenceFrequency.WEEKLY, interval: 2, startOn: '2026-01-05' }],
			['monthly from the 31st', { frequency: RecurrenceFrequency.MONTHLY, startOn: '2026-01-31' }],
			[
				'monthly on the last day',
				{
					frequency: RecurrenceFrequency.MONTHLY,
					startOn: '2026-01-10',
					dayOfMonth: RECURRENCE_LAST_DAY_OF_MONTH
				}
			],
			['monthly on the 5th', { frequency: RecurrenceFrequency.MONTHLY, startOn: '2026-01-20', dayOfMonth: 5 }],
			['quarterly', { frequency: RecurrenceFrequency.QUARTERLY, interval: 1, startOn: '2026-02-28' }],
			['half-yearly', { frequency: RecurrenceFrequency.HALF_YEARLY, startOn: '2026-08-31' }],
			['every two years', { frequency: RecurrenceFrequency.YEARLY, interval: 2, startOn: '2026-03-01' }]
		];

		it.each(rules)('agrees with counting one by one, for every day of two years: %s', (_name, rule) => {
			const known = occurrencesUntil({ ...rule }, '2028-12-31');
			let day = addDaysToDay(rule.startOn, -40);

			while (day <= '2028-01-31') {
				const expected = known.filter((occurrence) => occurrence <= day).length - 1;
				expect([day, lastOccurrenceIndexOnOrBefore(rule, day)]).toEqual([day, expected]);
				day = addDaysToDay(day, 1);
			}
		});
	});

	describe('end day and count', () => {
		it('stops at the end day, the end day included', () => {
			const rule = { frequency: RecurrenceFrequency.MONTHLY, startOn: '2026-01-10', endOn: '2026-04-10' };

			expect(occurrencesUntil(rule, '2027-01-01')).toEqual([
				'2026-01-10',
				'2026-02-10',
				'2026-03-10',
				'2026-04-10'
			]);
		});

		it('stops after the number of occurrences', () => {
			const rule = { frequency: RecurrenceFrequency.WEEKLY, startOn: '2026-01-05', maxOccurrences: 3 };

			expect(occurrencesUntil(rule, '2027-01-01')).toEqual(['2026-01-05', '2026-01-12', '2026-01-19']);
			expect(occurrenceAt(rule, 3)).toBeNull();
		});

		it('has no occurrence before the first', () => {
			expect(occurrenceAt({ frequency: RecurrenceFrequency.DAILY, startOn: '2026-01-05' }, -1)).toBeNull();
		});
	});

	describe('previews and ranges', () => {
		const rule = { frequency: RecurrenceFrequency.QUARTERLY, startOn: '2026-01-31', maxOccurrences: 5 };

		it('previews the next occurrences after a day, within the count', () => {
			expect(nextOccurrences(rule, '2026-04-30', 3)).toEqual(['2026-07-31', '2026-10-31', '2027-01-31']);
			expect(nextOccurrences(rule, '2026-12-01', 3)).toEqual(['2027-01-31']);
			expect(nextOccurrences(rule, '2020-01-01', 2)).toEqual(['2026-01-31', '2026-04-30']);
		});

		it('lists the occurrences of a range, both ends included', () => {
			expect(occurrencesBetween(rule, '2026-04-30', '2026-10-31')).toEqual([
				'2026-04-30',
				'2026-07-31',
				'2026-10-31'
			]);
			expect(occurrencesBetween(rule, '2026-05-01', '2026-07-30')).toEqual([]);
		});
	});

	describe('periods', () => {
		it('runs each period to the day before the next occurrence, which is its run day', () => {
			const rule = { frequency: RecurrenceFrequency.MONTHLY, startOn: '2026-01-31' };

			expect(recurrencePeriodAt(rule, 0)).toEqual({
				index: 0,
				startDay: '2026-01-31',
				endDay: '2026-02-27',
				runDay: '2026-02-28'
			});
			expect(recurrencePeriodAt(rule, 1)).toEqual({
				index: 1,
				startDay: '2026-02-28',
				endDay: '2026-03-30',
				runDay: '2026-03-31'
			});
		});
	});

	describe('rules that cannot be counted', () => {
		it.each<[string, Partial<IRecurrenceRule>, RegExp]>([
			['an unknown frequency', { frequency: 'HOURLY' as RecurrenceFrequency }, /Unknown frequency/],
			['a start that is not a day', { startOn: '2026-02-30' }, /start day/],
			['an interval of zero', { interval: 0 }, /interval/],
			['a fractional interval', { interval: 1.5 }, /interval/],
			['a day of the month of 32', { dayOfMonth: 32 }, /day of the month/],
			['a day of the month of -2', { dayOfMonth: -2 }, /day of the month/],
			['an end that is not a day', { endOn: 'soon' }, /end day/],
			['a negative count', { maxOccurrences: -1 }, /number of occurrences/]
		])('refuses %s', (_name, change, problem) => {
			const rule = {
				frequency: RecurrenceFrequency.MONTHLY,
				startOn: '2026-01-31',
				...change
			} as IRecurrenceRule;

			expect(recurrenceRuleProblem(rule)).toMatch(problem);
			expect(() => occurrenceAt(rule, 0)).toThrow(RangeError);
		});

		it('accepts a rule with only its frequency and start', () => {
			expect(recurrenceRuleProblem({ frequency: RecurrenceFrequency.YEARLY, startOn: '2026-01-01' })).toBeNull();
		});
	});
});
