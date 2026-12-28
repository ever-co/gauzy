import { formatMoney } from './payroll-money.pipe';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

describe('formatMoney', () => {
	it.each([
		[1234.5, 'EUR', 'en', '€1,234.50'],
		[-450.5, 'USD', 'en', '-$450.50'],
		[1000, 'JPY', 'en', '¥1,000'],
		// The register keeps two digits in every currency: 100.5 is not 101.
		[100.5, 'JPY', 'en', '¥100.5'],
		[12.34, 'KRW', 'en', '₩12.34'],
		[undefined, 'EUR', 'en', '€0.00'],
		[7, 'not a code', 'en', '7.00 not a code']
	])('writes %p %s for a reader of %s as %s', (value, currency, locale, text) => {
		expect(formatMoney(value, currency, locale)).toBe(text);
	});
});
