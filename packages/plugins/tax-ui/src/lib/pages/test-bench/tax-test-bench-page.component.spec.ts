// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	CountryService: class CountryService {},
	CurrencyService: class CurrencyService {}
}));

import { Refusal, TaxHarness, TaxRoutes } from '../../../testing/tax-harness';
import { ITaxCalculation } from '../../tax-ui.models';
import { TaxTestBenchPageComponent } from './tax-test-bench-page.component';

const listOf = <T>(...items: T[]) => ({ items, total: items.length });

const calculation: ITaxCalculation = {
	currency: 'CAD',
	netTotal: '100.000000',
	taxTotal: '14.975000',
	grossTotal: '114.975000',
	lines: [
		{
			taxRegimeId: 'regime-1',
			taxLines: [
				{
					name: 'Goods and services tax',
					code: 'CA-GST',
					rate: '0.050000',
					isCompound: false,
					isInclusive: false,
					baseAmount: '100.000000',
					amount: '5.000000',
					postingKey: 'gst',
					metadata: { amountType: 'PERCENT' }
				},
				{
					name: 'Bottle deposit',
					rate: '0.075000',
					isCompound: false,
					isInclusive: false,
					baseAmount: '100.000000',
					amount: '9.975000',
					metadata: { amountType: 'FIXED' }
				}
			]
		}
	]
};

const answers: TaxRoutes = {
	'POST /tax-regimes/resolve': {
		taxRegimeId: 'regime-1',
		code: 'DOMESTIC',
		name: 'Domestic',
		matchLevel: 'COUNTRY_PROVINCE'
	},
	'POST /tax-rates/resolve': [
		{
			taxRateId: 'rate-1',
			name: 'General rate',
			code: 'GEN',
			rate: '0.200000',
			amountType: 'PERCENT',
			isCompound: false,
			isInclusive: false,
			matchLevel: 'COUNTRY',
			isWinner: true
		}
	],
	'POST /tax-rates/calculate': calculation
};

/** Settings → Tax test bench, against the routes documents are taxed through. */
describe('TaxTestBenchPageComponent', () => {
	let page: TaxHarness<TaxTestBenchPageComponent>;

	function render(routes: TaxRoutes = {}) {
		page = new TaxHarness();
		return page.render(TaxTestBenchPageComponent, {
			'GET /tax-categories/pagination': listOf({ id: 'category-1', name: 'Standard', code: 'STD' }),
			'GET /tax-regimes/pagination': listOf({ id: 'regime-1', name: 'Domestic', code: 'DOMESTIC' }),
			...answers,
			...routes
		});
	}

	it('asks the three routes about the same document', () => {
		render();
		page.choose('category', 'category-1')
			.choose('country', 'CA')
			.type('province', 'QC')
			.type('postal-code', 'H2X 1Y4')
			.choose('regime', 'regime-1')
			.tick('registered')
			.type('amount', '100.1')
			.type('quantity', '2')
			.type('date', '2026-07-01')
			.submit('bench');

		const terms = {
			taxRegimeId: 'regime-1',
			partyTaxRegistrationPresent: true,
			documentDirection: 'SALE',
			countryCode: 'CA',
			provinceCode: 'QC',
			postalCode: 'H2X 1Y4',
			regionTaxInclusive: false,
			at: '2026-07-01T00:00:00.000Z'
		};
		expect(page.backend.writes()).toEqual([
			{ route: 'POST /tax-regimes/resolve', body: { ...terms, taxCategoryId: 'category-1' } },
			{ route: 'POST /tax-rates/resolve', body: { ...terms, taxCategoryId: 'category-1' } },
			{
				route: 'POST /tax-rates/calculate',
				body: {
					...terms,
					currency: 'CAD',
					lines: [{ taxCategoryId: 'category-1', amount: '100.1', quantity: '2' }]
				}
			}
		]);
	});

	it('writes nothing: every request is a read of the settings or one of the three questions', () => {
		render();
		page.submit('bench').choose('side', 'PURCHASE').submit('bench');
		const asked = new Set(page.backend.writes().map(({ route }) => route));
		expect([...asked].sort()).toEqual(Object.keys(answers).sort());
	});

	it('leaves empty fields out, so the API uses its defaults', () => {
		render();
		page.submit('bench');
		const [regime, , calculate] = page.backend.writes().map(({ body }) => JSON.parse(JSON.stringify(body)));
		const terms = { partyTaxRegistrationPresent: false, documentDirection: 'SALE', regionTaxInclusive: false };
		expect(regime).toEqual(terms);
		expect(calculate).toEqual({ ...terms, currency: 'CAD', lines: [{ amount: '100', quantity: '1' }] });
	});

	it('shows the regime, the calculated tax with its lines, and the general rates', () => {
		render().submit('bench');
		expect(page.text('answer-regime')).toContain('Domestic (DOMESTIC)');
		expect(page.text('answer-regime')).toContain('TAX_ENGINE.MATCH.COUNTRY_PROVINCE');
		expect(page.text('net')).toContain('100.00');
		expect(page.text('gross')).toContain('114.9');
		const lines = page.text('tax-lines');
		expect(lines).toContain('CA-GST');
		expect(lines).toContain('5%');
		expect(lines).toContain('gst');
		expect(page.text('general-rates')).toContain('20%');
		expect(page.text('general-rates')).toContain('TAX_ENGINE.MATCH.COUNTRY');
	});

	it('does not show the percentage of its rate for a fixed amount, nor a fixed amount for a rate of 0%', () => {
		const [line] = calculation.lines[0].taxLines;
		const zero = { ...line, rate: '0.000000', amount: '0.000000' };
		let answer = calculation;
		render({ 'POST /tax-rates/calculate': () => answer }).submit('bench');
		expect(page.text('tax-lines')).toContain('TAX_ENGINE.RATES.FIXED');
		expect(page.text('tax-lines')).not.toContain('7.5%');

		answer = { ...calculation, lines: [{ taxLines: [zero] }] };
		page.submit('bench');
		expect(page.text('tax-lines')).toContain('0%');
		expect(page.text('tax-lines')).not.toContain('TAX_ENGINE.RATES.FIXED');
	});

	it('says that the general rates do not take the regime into account', () => {
		render().submit('bench');
		expect(page.text('answer-rates ignores-regime')).toBe('TAX_ENGINE.TEST_BENCH.GENERAL_RATES_NOTE');
	});

	it('says so when no regime applies', () => {
		render({ 'POST /tax-regimes/resolve': null }).submit('bench');
		expect(page.has('no-regime')).toBe(true);
	});

	it('keeps the other answers when one route refuses', () => {
		const reason = 'No tax rate matches the destination.';
		render({ 'POST /tax-rates/resolve': new Refusal(400, reason) }).submit('bench');
		expect(page.text('answer-rates refusal')).toBe(reason);
		expect(page.has('general-rates')).toBe(false);
		expect(page.has('tax-lines')).toBe(true);
	});

	it('takes the answers away once the question changes', () => {
		render().submit('bench');
		expect(page.has('answer-calculation')).toBe(true);
		page.type('amount', '50');
		expect(page.has('answer-calculation')).toBe(false);
	});

	it('asks nothing without an amount, a quantity and a currency', () => {
		render();
		page.type('amount', '').type('quantity', '0').choose('currency', null).submit('bench');
		for (const field of ['amount', 'quantity', 'currency']) {
			expect(page.has(`error-tax-bench-${field}`)).toBe(true);
		}
		expect(page.backend.writes()).toEqual([]);
	});

	it('works for someone who may view rates only', () => {
		render({
			'GET /tax-categories/pagination': new Refusal(403),
			'GET /tax-regimes/pagination': new Refusal(403)
		}).submit('bench');
		expect(page.has('tax-lines')).toBe(true);
	});

	it('is closed while the feature is off', () => {
		render({ 'GET /tax-categories/pagination': new Refusal(404) });
		expect(page.has('unavailable')).toBe(true);
		expect(page.has('bench')).toBe(false);
	});

	it('starts over with the currency of the organization the user switches to', () => {
		render().submit('bench');
		page.visitor.organization$.next({ id: 'org-2', tenantId: 'tenant-1', currency: 'EUR' });
		page.settle();
		expect(page.has('answer-calculation')).toBe(false);
		page.submit('bench');
		expect(page.backend.writes().at(-1)?.body.currency).toBe('EUR');
	});
});
