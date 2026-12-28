// The core barrel boots the whole application graph; the pattern engine reaches only its day rules.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/recurrence/recurrence.rules'));

import { fiscalYearFromStartDate } from './fiscal-label';
import {
	formatDocumentNumber,
	numberCounterKey,
	numberPatternProblem,
	organizationNumberPatternProblem,
	resolveNumberPattern,
	usesFiscalYear
} from './pattern';

/** July 1: a fiscal year that starts and ends inside two calendar years. */
const FISCAL_START_DATE = new Date('2020-07-01T00:00:00.000Z');

/** The number a pattern gives on a day, for the organization ACME with a fiscal year from July 1. */
function numberOn(pattern: string, day: string, value = 1): string {
	return formatDocumentNumber(resolve(pattern, day), value);
}

/** The counter a pattern counts on, on a day, for the same organization. */
function counterOn(pattern: string, day: string): string {
	return numberCounterKey('INVOICE', resolve(pattern, day));
}

function resolve(pattern: string, day: string) {
	return resolveNumberPattern(pattern, {
		day,
		organizationCode: 'ACME',
		fiscalYear: fiscalYearFromStartDate(FISCAL_START_DATE, day)
	});
}

describe('number pattern', () => {
	describe('tokens', () => {
		it.each([
			// The calendar year, month and day turn over together at midnight on December 31.
			['{YYYY}-{#}', '2026-12-31', '2026-1'],
			['{YYYY}-{#}', '2027-01-01', '2027-1'],
			['{YY}-{#}', '2099-12-31', '99-1'],
			['{YY}-{#}', '2100-01-01', '00-1'],
			['{YYYY}{MM}-{#}', '2026-01-31', '202601-1'],
			['{YYYY}{MM}-{#}', '2026-02-01', '202602-1'],
			['{DD}.{MM}.{YYYY}/{#}', '2028-02-29', '29.02.2028/1'],
			['{DD}.{MM}.{YYYY}/{#}', '2028-03-01', '01.03.2028/1'],
			// The day of the year, in a common year and in a leap year.
			['{YYYY}.{DAY_OF_YEAR}-{#}', '2026-01-01', '2026.001-1'],
			['{YYYY}.{DAY_OF_YEAR}-{#}', '2026-03-01', '2026.060-1'],
			['{YYYY}.{DAY_OF_YEAR}-{#}', '2026-12-31', '2026.365-1'],
			['{YYYY}.{DAY_OF_YEAR}-{#}', '2028-03-01', '2028.061-1'],
			['{YYYY}.{DAY_OF_YEAR}-{#}', '2028-12-31', '2028.366-1'],
			// The week changes on Monday.
			['{YYYY}-W{WEEK}-{#}', '2026-02-15', '2026-W07-1'],
			['{YYYY}-W{WEEK}-{#}', '2026-02-16', '2026-W08-1'],
			// The week stays inside the calendar year of the day, at both ends of it.
			['{YYYY}-W{WEEK}-{#}', '2025-12-28', '2025-W52-1'],
			['{YYYY}-W{WEEK}-{#}', '2025-12-29', '2025-W53-1'],
			['{YYYY}-W{WEEK}-{#}', '2026-01-01', '2026-W01-1'],
			['{YYYY}-W{WEEK}-{#}', '2026-01-05', '2026-W02-1'],
			['{YYYY}-W{WEEK}-{#}', '2026-12-31', '2026-W53-1'],
			['{YYYY}-W{WEEK}-{#}', '2027-01-03', '2027-W00-1'],
			['{YYYY}-W{WEEK}-{#}', '2027-01-04', '2027-W01-1'],
			// 1968 starts on a Monday, before the day the weeks are counted from.
			['{YYYY}-W{WEEK}-{#}', '1968-01-01', '1968-W01-1'],
			['{YYYY}-W{WEEK}-{#}', '1968-01-08', '1968-W02-1'],
			// The fiscal year from July 1: labeled by the year it ends in, `FISCAL_START` by the year it starts in.
			['{FISCAL_START}/{FISCAL_YEAR}-{#}', '2026-06-30', '2025/2026-1'],
			['{FISCAL_START}/{FISCAL_YEAR}-{#}', '2026-07-01', '2026/2027-1'],
			['{FISCAL_START}/{FISCAL_YEAR}-{#}', '2027-01-01', '2026/2027-1'],
			['INV-{ORG}-{FISCAL_YEAR}-{#####}', '2026-07-01', 'INV-ACME-2027-00001']
		])('resolves %s on %s to %s', (pattern, day, expected) => {
			expect(numberOn(pattern, day)).toBe(expected);
		});

		it('shows the label the fiscal calendar gives, whatever it reads', () => {
			const resolved = resolveNumberPattern('{FISCAL_YEAR}/{FISCAL_START}-{##}', {
				day: '2027-02-01',
				fiscalYear: { label: 'FY26-27', startOn: '2026-10-01' }
			});

			expect(formatDocumentNumber(resolved, 7)).toBe('FY26-27/2026-07');
		});

		it('says which patterns need a fiscal year', () => {
			expect(usesFiscalYear('{FISCAL_YEAR}-{#}')).toBe(true);
			expect(usesFiscalYear('{#}/{FISCAL_START}')).toBe(true);
			expect(usesFiscalYear('{YYYY}-{#}')).toBe(false);
		});
	});

	describe('counter', () => {
		it.each([
			[1, 'SO-00001'],
			[99999, 'SO-99999'],
			// More digits than the padding are shown whole.
			[100000, 'SO-100000']
		])('pads the value %i to %s', (value, expected) => {
			expect(numberOn('SO-{#####}', '2026-05-04', value)).toBe(expected);
		});

		it('names the counter by the key base of the series and the resolved prefix', () => {
			expect(counterOn('INV-{ORG}-{FISCAL_YEAR}-{#####}', '2026-07-01')).toBe('INVOICE@INV-ACME-2027-');
			expect(counterOn('{#####}', '2026-07-01')).toBe('INVOICE@');
		});

		it.each([
			['a year token', '{YYYY}-{###}', '2026-12-31', '2027-01-01'],
			['a month token', '{YYYY}{MM}-{###}', '2026-01-31', '2026-02-01'],
			['a week token', '{YYYY}-{WEEK}-{###}', '2026-02-15', '2026-02-16'],
			['a day of year token', '{YYYY}-{DAY_OF_YEAR}-{###}', '2026-02-15', '2026-02-16'],
			['a fiscal year token', '{FISCAL_YEAR}-{###}', '2026-06-30', '2026-07-01'],
			['a year token after the counter', '{###}/{YYYY}', '2026-12-31', '2027-01-01']
		])('starts another counter when %s changes', (_, pattern, lastDay, firstDay) => {
			expect(counterOn(pattern, firstDay)).not.toBe(counterOn(pattern, lastDay));
		});

		it('never counts two patterns on one key, whatever their fixed text holds', () => {
			expect(counterOn('{##}-26', '2026-07-01')).toBe('INVOICE@{#}-26');
			expect(counterOn('PO#{##}', '2026-07-01')).toBe('INVOICE@PO#');
			// The text before one counter reads like the counter and the text after the other.
			expect(counterOn('PO#26-{##}', '2026-07-01')).not.toBe(counterOn('PO{##}26-', '2026-07-01'));
		});

		it('never reads a short code as the counter of another pattern', () => {
			const day = '2026-07-01';
			const shortCode = resolveNumberPattern('{ORG}{#}', { day, organizationCode: 'A{#}B' });

			expect(numberCounterKey('INVOICE', shortCode)).toBe('INVOICE@A{{#}B');
			expect(numberCounterKey('INVOICE', resolveNumberPattern('A{#}B', { day }))).toBe('INVOICE@A{#}B');
		});

		it('keeps one counter while the resolved prefix stays the same', () => {
			expect(counterOn('{YYYY}-{###}', '2026-01-01')).toBe(counterOn('{YYYY}-{###}', '2026-12-31'));
			expect(counterOn('{FISCAL_YEAR}-{###}', '2026-07-01')).toBe(counterOn('{FISCAL_YEAR}-{###}', '2027-06-30'));
		});

		it('never comes back to an earlier week of the calendar year', () => {
			expect(counterOn('{YYYY}-{WEEK}-{###}', '2025-12-30')).not.toBe(
				counterOn('{YYYY}-{WEEK}-{###}', '2025-01-02')
			);
			expect(counterOn('{YYYY}-{WEEK}-{###}', '2022-12-31')).not.toBe(
				counterOn('{YYYY}-{WEEK}-{###}', '2022-01-01')
			);
		});

		it('gives no two days the same number without a separator', () => {
			// Day 1 with the value 11 and day 11 with the value 1.
			expect(numberOn('{YYYY}{DAY_OF_YEAR}{#}', '2026-01-01', 11)).not.toBe(
				numberOn('{YYYY}{DAY_OF_YEAR}{#}', '2026-01-11', 1)
			);
		});

		it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])('refuses the value %d', (value) => {
			expect(() => numberOn('SO-{#}', '2026-05-04', value)).toThrow('whole numbers from 0');
		});

		it('refuses a number longer than a document stores, and a key longer than a number record stores', () => {
			// A short code this long passes the pattern on its own, and is refused where the organization is known.
			const resolved = resolveNumberPattern('{ORG}{#####}', {
				day: '2026-05-04',
				organizationCode: 'A'.repeat(60)
			});

			expect(() => formatDocumentNumber(resolved, 1)).toThrow('65 characters long; a document holds at most 64');
			expect(() => numberCounterKey('B'.repeat(100), resolved)).toThrow(
				'161 characters long; it holds at most 160'
			);
		});
	});

	describe('longest number', () => {
		it('refuses a pattern whose shortest number is longer than a document stores', () => {
			// 50 characters, the 4 of the year, a separator, and the padding of the counter.
			const pattern = (padding: number) => `${'A'.repeat(50)}{YYYY}-{${'#'.repeat(padding)}}`;

			expect(numberPatternProblem(pattern(9))).toBeNull();
			expect(numberOn(pattern(9), '2026-05-04')).toHaveLength(64);
			expect(numberPatternProblem(pattern(10))).toContain('gives numbers of at least 65 characters');
			expect(() => resolveNumberPattern(pattern(10), { day: '2026-05-04' })).toThrow(
				'gives numbers of at least 65 characters'
			);
		});

		it.each([
			['{YYYY}', '2026'],
			['{YY}', '26'],
			['{MM}', '05'],
			['{DD}', '04'],
			['{DAY_OF_YEAR}', '124'],
			['{WEEK}', '19'],
			['{FISCAL_START}', '2025']
		])('counts what %s shows', (token, shown) => {
			const fixedText = 'A'.repeat(63 - shown.length);

			expect(numberOn(`${fixedText}${token}{#}`, '2026-05-04')).toBe(`${fixedText}${shown}1`);
			expect(numberPatternProblem(`${fixedText}A${token}{#}`)).toContain('at least 65 characters');
		});

		it('counts the short code of the organization the pattern is saved for', () => {
			const pattern = `${'A'.repeat(55)}-{ORG}-{###}`;

			expect(numberPatternProblem(pattern)).toBeNull();
			expect(organizationNumberPatternProblem(pattern, 'ACME')).toBeNull();
			expect(organizationNumberPatternProblem(pattern, ' ACMES ')).toContain('at least 65 characters');
		});
	});

	describe('refusals', () => {
		it.each([
			['', 'The pattern is empty.'],
			['   ', 'The pattern is empty.'],
			['INV-{YYYY}', 'has no counter'],
			['INV-2026', 'has no counter'],
			['{##}-{###}', 'has 2 counters'],
			['INV-{YEAR}-{###}', 'the unknown token {YEAR}'],
			['INV-{yyyy}-{###}', 'the unknown token {yyyy}'],
			['INV-{}-{###}', 'the unknown token {}'],
			['INV-{# #}', 'the unknown token {# #}'],
			['INV-{###', 'an unmatched "{"'],
			['INV-###}', 'an unmatched "}"'],
			['{{###}}', 'an unmatched "{"'],
			[`${'A'.repeat(118)}{#}`, 'is 121 characters long; it holds at most 120']
		])('refuses %j', (pattern, reason) => {
			expect(numberPatternProblem(pattern)).toContain(reason);
			expect(organizationNumberPatternProblem(pattern, 'ACME')).toContain(reason);
			expect(() => resolveNumberPattern(pattern, { day: '2026-05-04' })).toThrow(reason);
		});

		it.each([undefined, null, '', '  '])('refuses {ORG} when the short code is %j', (organizationCode) => {
			const pattern = 'INV-{ORG}-{###}';

			expect(organizationNumberPatternProblem(pattern, organizationCode)).toContain(
				'the organization has no short code'
			);
			expect(() => resolveNumberPattern(pattern, { day: '2026-05-04', organizationCode })).toThrow(
				'the organization has no short code'
			);
		});

		it('takes {ORG} with a short code, any other pattern without one, and {ORG} in a pattern on its own', () => {
			expect(organizationNumberPatternProblem('INV-{ORG}-{###}', 'ACME')).toBeNull();
			expect(organizationNumberPatternProblem('INV-{YYYY}-{###}', null)).toBeNull();
			expect(numberPatternProblem('INV-{ORG}-{###}')).toBeNull();
		});

		it('refuses a day that does not exist and a fiscal token without a fiscal year', () => {
			expect(() => resolveNumberPattern('{YYYY}-{#}', { day: '2026-02-30' })).toThrow('is not a day: 2026-02-30');
			expect(() => resolveNumberPattern('{FISCAL_YEAR}-{#}', { day: '2026-05-04' })).toThrow(
				'shows the fiscal year, and none is known for 2026-05-04'
			);
		});
	});
});
