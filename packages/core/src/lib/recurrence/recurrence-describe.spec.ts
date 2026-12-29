import { resolve } from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import { I18nModule, I18nService } from 'nestjs-i18n';
import {
	IRecurrenceRule,
	IRecurrenceText,
	RECURRENCE_LAST_DAY_OF_MONTH,
	RECURRENCE_LAST_WEEKDAY_OF_MONTH,
	RecurrenceFrequency,
	RecurrenceTextParam,
	WeekDaysEnum
} from '@gauzy/contracts';
import { describeRecurrence } from './recurrence-describe';

const { MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY, SUNDAY } = WeekDaysEnum;
const { DAILY, WEEKLY, MONTHLY, QUARTERLY, HALF_YEARLY, YEARLY } = RecurrenceFrequency;

const text = (key: string, params?: Record<string, RecurrenceTextParam>): IRecurrenceText => ({
	key: `RECURRENCE.${key}`,
	...(params && { params })
});

describe('describing a recurrence', () => {
	it.each<[string, IRecurrenceRule, IRecurrenceText[]]>([
		['every day', { frequency: DAILY, startOn: '2026-01-05' }, [text('EVERY_DAY')]],
		[
			'every 3 days',
			{ frequency: DAILY, interval: 3, startOn: '2026-01-05' },
			[text('EVERY_N_DAYS', { count: 3 })]
		],
		[
			'every week on the weekday it starts on',
			{ frequency: WEEKLY, startOn: '2026-01-07' },
			[text('EVERY_WEEK', { weekdays: [text('WEEKDAY.WEDNESDAY')] })]
		],
		[
			'every two weeks on a list of weekdays, in the order of the week',
			{ frequency: WEEKLY, interval: 2, startOn: '2026-01-05', weekdays: [SUNDAY, THURSDAY, MONDAY] },
			[
				text('EVERY_N_WEEKS', {
					count: 2,
					weekdays: [text('WEEKDAY.MONDAY'), text('WEEKDAY.THURSDAY'), text('WEEKDAY.SUNDAY')]
				})
			]
		],
		[
			'a list of weekdays in a week that starts on Sunday',
			{ frequency: WEEKLY, startOn: '2026-01-05', weekdays: [MONDAY, SUNDAY], startWeekOn: SUNDAY },
			[text('EVERY_WEEK', { weekdays: [text('WEEKDAY.SUNDAY'), text('WEEKDAY.MONDAY')] })]
		],
		[
			'every month on the day it starts on',
			{ frequency: MONTHLY, startOn: '2026-01-15' },
			[text('EVERY_MONTH', { on: text('DAY_OF_MONTH', { day: 15 }) })]
		],
		[
			'every month on the last day',
			{ frequency: MONTHLY, startOn: '2026-01-15', dayOfMonth: RECURRENCE_LAST_DAY_OF_MONTH },
			[text('EVERY_MONTH', { on: text('LAST_DAY_OF_MONTH') })]
		],
		[
			'every month from the 31st, on the last day of shorter months',
			{ frequency: MONTHLY, startOn: '2026-01-31' },
			[text('EVERY_MONTH', { on: text('DAY_OF_MONTH', { day: 31 }) }), text('MONTH_WITHOUT_DAY_ENDS_ON_LAST')]
		],
		[
			'every month that has a 31st',
			{ frequency: MONTHLY, startOn: '2026-01-31', skipMissingDay: true },
			[text('EVERY_MONTH', { on: text('DAY_OF_MONTH', { day: 31 }) }), text('MONTH_WITHOUT_DAY_SKIPPED')]
		],
		[
			'every quarter, in months that all have the day',
			{ frequency: QUARTERLY, startOn: '2026-03-30', skipMissingDay: true },
			[text('EVERY_N_MONTHS', { count: 3, on: text('DAY_OF_MONTH', { day: 30 }) })]
		],
		[
			'every half year, in months of which one lacks the day',
			{ frequency: HALF_YEARLY, startOn: '2026-08-30' },
			[
				text('EVERY_N_MONTHS', { count: 6, on: text('DAY_OF_MONTH', { day: 30 }) }),
				text('MONTH_WITHOUT_DAY_ENDS_ON_LAST')
			]
		],
		[
			'every month on the last Friday',
			{
				frequency: MONTHLY,
				startOn: '2026-01-15',
				weekdayOfMonth: { weekday: FRIDAY, position: RECURRENCE_LAST_WEEKDAY_OF_MONTH }
			},
			[text('EVERY_MONTH', { on: text('WEEKDAY_OF_MONTH.LAST.FRIDAY') })]
		],
		[
			'every other month with a fifth Monday',
			{
				frequency: MONTHLY,
				interval: 2,
				startOn: '2026-01-15',
				weekdayOfMonth: { weekday: MONDAY, position: 5 }
			},
			[
				text('EVERY_N_MONTHS', { count: 2, on: text('WEEKDAY_OF_MONTH.FIFTH.MONDAY') }),
				text('MONTH_WITHOUT_DAY_SKIPPED')
			]
		],
		[
			'every year on a day',
			{ frequency: YEARLY, startOn: '2026-03-08' },
			[text('EVERY_YEAR', { on: text('DAY_OF_YEAR', { month: text('MONTH.MARCH'), day: 8 }) })]
		],
		[
			'every 12 months, which is every year',
			{ frequency: MONTHLY, interval: 12, startOn: '2026-03-08' },
			[text('EVERY_YEAR', { on: text('DAY_OF_YEAR', { month: text('MONTH.MARCH'), day: 8 }) })]
		],
		[
			'a very long step of years, from a day some months lack',
			{ frequency: YEARLY, interval: Number.MAX_SAFE_INTEGER, startOn: '2026-03-31' },
			[
				text('EVERY_N_YEARS', {
					count: Number.MAX_SAFE_INTEGER,
					on: text('DAY_OF_YEAR', { month: text('MONTH.MARCH'), day: 31 })
				})
			]
		],
		[
			'a very long step of half years, which is one of whole years',
			{ frequency: HALF_YEARLY, interval: Number.MAX_SAFE_INTEGER - 1, startOn: '2026-03-08' },
			[
				text('EVERY_N_YEARS', {
					count: (Number.MAX_SAFE_INTEGER - 1) / 2,
					on: text('DAY_OF_YEAR', { month: text('MONTH.MARCH'), day: 8 })
				})
			]
		],
		[
			'every two years on the last day of February',
			{ frequency: YEARLY, interval: 2, startOn: '2026-02-01', dayOfMonth: RECURRENCE_LAST_DAY_OF_MONTH },
			[text('EVERY_N_YEARS', { count: 2, on: text('LAST_DAY_OF_YEAR_MONTH', { month: text('MONTH.FEBRUARY') }) })]
		],
		[
			'every year on the fourth Thursday of November',
			{ frequency: YEARLY, startOn: '2026-11-01', weekdayOfMonth: { weekday: THURSDAY, position: 4 } },
			[
				text('EVERY_YEAR', {
					on: text('WEEKDAY_OF_YEAR', {
						weekday: text('WEEKDAY_OF_MONTH.FOURTH.THURSDAY'),
						month: text('MONTH.NOVEMBER')
					})
				})
			]
		],
		[
			'every leap day',
			{ frequency: YEARLY, startOn: '2028-02-29', skipMissingDay: true },
			[
				text('EVERY_YEAR', { on: text('DAY_OF_YEAR', { month: text('MONTH.FEBRUARY'), day: 29 }) }),
				text('YEAR_WITHOUT_DAY_SKIPPED')
			]
		],
		[
			'every year from a leap day, on the 28th in other years',
			{ frequency: YEARLY, startOn: '2028-02-29' },
			[
				text('EVERY_YEAR', { on: text('DAY_OF_YEAR', { month: text('MONTH.FEBRUARY'), day: 29 }) }),
				text('YEAR_WITHOUT_DAY_ENDS_ON_LAST')
			]
		],
		[
			'an end day, a count and skipped days',
			{
				frequency: DAILY,
				startOn: '2026-01-05',
				endOn: '2026-12-31',
				maxOccurrences: 20,
				skipDates: ['2026-01-09', '2026-01-07', '2026-01-09']
			},
			[
				text('EVERY_DAY'),
				text('UNTIL', { day: '2026-12-31' }),
				text('TIMES', { count: 20 }),
				text('EXCEPT', { days: ['2026-01-07', '2026-01-09'] })
			]
		]
	])('names %s', (_name, rule, expected) => {
		expect(describeRecurrence(rule)).toEqual(expected);
	});

	it('refuses a rule that cannot be counted', () => {
		expect(() => describeRecurrence({ frequency: WEEKLY, startOn: '2026-01-05', weekdays: [] })).toThrow(
			RangeError
		);
	});
});

describe('the texts of a described recurrence', () => {
	const LANGUAGES = ['en', 'bg', 'he', 'ru'];
	let moduleRef: TestingModule;
	let i18n: I18nService;

	beforeAll(async () => {
		moduleRef = await Test.createTestingModule({
			imports: [
				I18nModule.forRoot({
					fallbackLanguage: 'en',
					loaderOptions: { path: resolve(__dirname, '../i18n'), watch: false },
					logging: false
				})
			]
		}).compile();
		await moduleRef.init();
		i18n = moduleRef.get(I18nService);
	});

	afterAll(() => moduleRef?.close());

	/** Says a parameter the way a client does: texts and days in the reader's language, lists joined by its rules. */
	function sayParam(param: RecurrenceTextParam, lang: string): string | number {
		if (Array.isArray(param)) {
			const parts = param.map((part: string | IRecurrenceText) => String(sayParam(part, lang)));
			return new Intl.ListFormat(lang).format(parts);
		}
		if (typeof param === 'string') {
			return new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(param));
		}
		return typeof param === 'number' ? param : say(param, lang);
	}

	function say({ key, params = {} }: IRecurrenceText, lang: string): string {
		const args = Object.fromEntries(Object.entries(params).map(([name, param]) => [name, sayParam(param, lang)]));
		return i18n.t(key, { lang, args });
	}

	const sayRule = (rule: IRecurrenceRule, lang: string) =>
		describeRecurrence(rule)
			.map((part) => say(part, lang))
			.join('. ');

	// cspell:disable
	it.each<[IRecurrenceRule, string, string]>([
		[
			{ frequency: DAILY, interval: 5, startOn: '2026-01-05', maxOccurrences: 1 },
			'Every 5 days. 1 time',
			'Каждые 5 дней. 1 раз'
		],
		[
			{
				frequency: WEEKLY,
				interval: 2,
				startOn: '2026-01-05',
				weekdays: [TUESDAY, WEDNESDAY],
				maxOccurrences: 3,
				skipDates: ['2026-01-07']
			},
			'Every 2 weeks on Tuesday and Wednesday. 3 times. Except on January 7, 2026',
			'Каждые 2 недели: вторник и среда. 3 раза. Кроме 7 января 2026 г.'
		],
		[
			{ frequency: MONTHLY, startOn: '2026-01-31', skipMissingDay: true, endOn: '2026-12-31' },
			'Every month on day 31. A month without this day is skipped. Until December 31, 2026',
			'Каждый месяц 31-го числа. Месяц без такого дня пропускается. До 31 декабря 2026 г. включительно'
		],
		[
			{ frequency: MONTHLY, startOn: '2026-01-01', weekdayOfMonth: { weekday: WEDNESDAY, position: 2 } },
			'Every month on the second Wednesday',
			'Каждый месяц во вторую среду'
		],
		[
			{ frequency: YEARLY, startOn: '2026-11-01', weekdayOfMonth: { weekday: THURSDAY, position: 4 } },
			'Every year on the fourth Thursday of November',
			'Каждый год в четвёртый четверг ноября'
		]
	])('say %j in two languages', (rule, english, russian) => {
		// cspell:enable
		expect(sayRule(rule, 'en')).toBe(english);
		expect(sayRule(rule, 'ru')).toBe(russian);
	});

	/** Rules that together use every key: each weekday, position, month, repeat, note and end. */
	function rulesOfEveryKey(): IRecurrenceRule[] {
		const weekdays = Object.values(WeekDaysEnum);
		const months = Array.from({ length: 12 }, (_none, index) => String(index + 1).padStart(2, '0'));
		const intervals = [1, 2, 5, 21];
		return [
			...intervals.flatMap((interval): IRecurrenceRule[] => [
				{ frequency: DAILY, interval, startOn: '2026-01-05', maxOccurrences: interval, endOn: '2030-01-01' },
				{ frequency: WEEKLY, interval, startOn: '2026-01-05', weekdays, skipDates: ['2026-01-06'] },
				{ frequency: MONTHLY, interval, startOn: '2026-01-31' },
				{ frequency: YEARLY, interval, startOn: '2028-02-29' }
			]),
			{ frequency: MONTHLY, startOn: '2026-01-31', skipMissingDay: true },
			{ frequency: MONTHLY, startOn: '2026-01-31', dayOfMonth: RECURRENCE_LAST_DAY_OF_MONTH },
			{ frequency: YEARLY, startOn: '2028-02-29', skipMissingDay: true },
			...months.map((month) => ({
				frequency: YEARLY,
				startOn: `2026-${month}-01`,
				dayOfMonth: RECURRENCE_LAST_DAY_OF_MONTH
			})),
			...[1, 2, 3, 4, 5, RECURRENCE_LAST_WEEKDAY_OF_MONTH].flatMap((position) =>
				weekdays.map((weekday) => ({
					frequency: YEARLY,
					startOn: '2026-01-01',
					weekdayOfMonth: { weekday, position }
				}))
			)
		];
	}

	/** The keys of a language file that hold a text, a plural form counting as its key. */
	function keysOf(texts: object, prefix: string): string[] {
		return Object.entries(texts).flatMap(([name, value]) => {
			const isText = typeof value === 'string' || 'other' in value;
			return isText ? [`${prefix}.${name}`] : keysOf(value, `${prefix}.${name}`);
		});
	}

	function keysUsed(param: RecurrenceTextParam): string[] {
		if (Array.isArray(param)) {
			return param.flatMap((part: string | IRecurrenceText) => keysUsed(part));
		}
		return typeof param === 'object' ? [param.key, ...Object.values(param.params ?? {}).flatMap(keysUsed)] : [];
	}

	it.each(LANGUAGES)('are all there in %s, and none is left over', (lang) => {
		const used = new Set(rulesOfEveryKey().flatMap((rule) => describeRecurrence(rule).flatMap(keysUsed)));
		const texts = i18n.getTranslations()[lang]['RECURRENCE'] as object;

		expect(keysOf(texts, 'RECURRENCE').sort()).toEqual([...used].sort());
	});

	it.each(LANGUAGES)('fill in every parameter in %s', (lang) => {
		for (const rule of rulesOfEveryKey()) {
			const said = sayRule(rule, lang);

			expect(said).not.toMatch(/[{}]|RECURRENCE|undefined|\[object/);
		}
	});
});
