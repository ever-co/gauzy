// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	CountryService: class CountryService {},
	CurrencyService: class CurrencyService {}
}));

import { PermissionsEnum } from '@gauzy/contracts';
import { Refusal, TaxHarness, TaxRoutes } from '../../../testing/tax-harness';
import { ITaxRate, ITaxRatePart } from '../../tax-ui.models';
import { TaxRatesPageComponent } from './tax-rates-page.component';

const owner = { organizationId: 'org-1', tenantId: 'tenant-1' };
const deletedAt = '2026-05-01T00:00:00.000Z';

const rate = (id: string, overrides: Partial<ITaxRate> = {}): ITaxRate => ({
	id,
	name: `Rate ${id}`,
	code: id.toUpperCase(),
	taxCategoryId: 'category-1',
	rate: '0.200000',
	amountType: 'PERCENT',
	direction: 'SALE',
	isCompound: false,
	isInclusive: null,
	isDefault: false,
	priority: 0,
	countryCode: 'CA',
	regimeMemberships: [],
	...overrides
});

const part = (overrides: Partial<ITaxRatePart> = {}): ITaxRatePart => ({
	id: 'part-1',
	sequence: 1,
	partType: 'TAX',
	factorPercent: '100.000000',
	baseFactor: '1.000000',
	amountType: 'PERCENT',
	fixedAmount: null,
	fixedCurrency: null,
	postingKey: null,
	label: null,
	metadata: null,
	...overrides
});

/** The part as the page writes it. */
const written = (overrides: Record<string, unknown> = {}) => ({
	sequence: 1,
	partType: 'TAX',
	factorPercent: 100,
	baseFactor: 1,
	amountType: 'PERCENT',
	fixedAmount: null,
	fixedCurrency: null,
	postingKey: null,
	label: null,
	metadata: null,
	...owner,
	...overrides
});

const listOf = <T>(...items: T[]) => ({ items, total: items.length });

/** Settings → Tax rates. */
describe('TaxRatesPageComponent', () => {
	let page: TaxHarness<TaxRatesPageComponent>;

	function render(routes: TaxRoutes, permissions = [PermissionsEnum.TAX_RATES_EDIT]) {
		page = new TaxHarness();
		page.visitor.permissions = permissions;
		return page.render(TaxRatesPageComponent, {
			'GET /tax-rates/pagination': listOf(),
			'GET /tax-categories/pagination': listOf({ id: 'category-1', name: 'Standard', code: 'STD' }),
			'GET /tax-regimes/pagination': listOf({ id: 'regime-1', name: 'Export', code: 'EXPORT' }),
			...routes
		});
	}

	it('lists how much, for what, where and in which regimes only', () => {
		render({
			'GET /tax-rates/pagination': listOf(
				rate('qst', {
					rate: '0.099750',
					provinceCode: 'QC',
					startsAt: '2026-01-01T00:00:00.000Z',
					regimeMemberships: [{ taxRegimeId: 'regime-1', taxRateId: 'qst' }]
				}),
				rate('deposit', { amountType: 'FIXED', rate: 0, countryCode: null }),
				rate('any', { isDefault: true, countryCode: null })
			)
		});
		expect(page.text('row-qst')).toContain('9.975%');
		expect(page.text('row-qst')).toContain('Standard');
		expect(page.text('row-qst')).toContain('CA / QC');
		expect(page.text('row-qst')).toContain('TAX_ENGINE.PERIOD.FROM');
		expect(page.has('row-qst limited-to')).toBe(true);
		expect(page.text('row-deposit')).toContain('TAX_ENGINE.RATES.FIXED');
		expect(page.text('row-deposit')).toContain('TAX_ENGINE.RATES.NO_PLACE');
		expect(page.has('row-deposit limited-to')).toBe(false);
		expect(page.text('row-any')).toContain('TAX_ENGINE.ZONE.ANY_COUNTRY');
	});

	it('shows that a rate of a country is limited to one of its regions', () => {
		render({ 'GET /tax-rates/pagination': listOf(rate('a', { regionId: 'region-1' }), rate('b')) });
		expect(page.text('row-a')).toContain('TAX_ENGINE.ZONE.REGION');
		expect(page.text('row-b')).not.toContain('TAX_ENGINE.ZONE.REGION');
	});

	it('works for someone who may not read categories and regimes', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a')),
			'GET /tax-categories/pagination': new Refusal(403),
			'GET /tax-regimes/pagination': new Refusal(403)
		});
		expect(page.has('row-a')).toBe(true);
	});

	it('finds a rate by its name, code, country or category', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a'), rate('b', { countryCode: 'FR', taxCategoryId: 'x' }))
		});
		page.type('search', 'fr');
		expect([page.has('row-a'), page.has('row-b')]).toEqual([false, true]);
		page.type('search', 'standard');
		expect([page.has('row-a'), page.has('row-b')]).toEqual([true, false]);
		page.type('search', 'nothing');
		expect(page.has('no-match')).toBe(true);
	});

	const fillIn = () =>
		page
			.click('new')
			.type('name', 'VAT')
			.choose('category', 'category-1')
			.type('percent', '8.1')
			.choose('country', 'CA');

	const created = {
		name: 'VAT',
		taxCategoryId: 'category-1',
		amountType: 'PERCENT',
		rate: 0.081,
		direction: 'SALE',
		isCompound: false,
		isDefault: false,
		priority: 0,
		countryCode: 'CA',
		...owner
	};

	it('creates a rate, and nothing more when it has no parts', () => {
		render({ 'POST /tax-rates': rate('new') });
		fillIn().submit();
		expect(page.backend.writes()).toEqual([{ route: 'POST /tax-rates', body: created }]);
		expect(page.has('editor')).toBe(false);
	});

	it('creates a rate and then its parts', () => {
		render({ 'POST /tax-rates': rate('new'), 'PUT /tax-rates/new/parts': [] });
		fillIn().click('add-part').type('part-0 share', '60').click('add-part').submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'POST /tax-rates', body: created },
			{
				route: 'PUT /tax-rates/new/parts',
				body: { parts: [written({ factorPercent: 60 }), written({ sequence: 2, factorPercent: 40 })] }
			}
		]);
	});

	it('deletes a new rate again when its parts are refused, since documents would be taxed without them', () => {
		render({
			'POST /tax-rates': rate('new'),
			'PUT /tax-rates/new/parts': new Refusal(400, 'A part is wrong.'),
			'DELETE /tax-rates/new': {}
		});
		fillIn().click('add-part').submit();
		expect(page.text('save-error')).toBe('A part is wrong.');
		expect(page.text('editor')).toContain('TAX_ENGINE.RATES.NEW');
		expect(page.backend.writes().map(({ route }) => route)).toEqual([
			'POST /tax-rates',
			'PUT /tax-rates/new/parts',
			'DELETE /tax-rates/new'
		]);
	});

	it('does not create the rate twice when it could not be deleted again', () => {
		render({
			'POST /tax-rates': rate('new'),
			'PUT /tax-rates/new/parts': new Refusal(400, 'A part is wrong.'),
			'DELETE /tax-rates/new': new Refusal(500)
		});
		fillIn().click('add-part').submit();
		expect(page.text('save-error')).toBe('TAX_ENGINE.ERRORS.HALF_SAVED');
		expect(page.text('editor')).toContain('TAX_ENGINE.RATES.EDIT_TITLE');

		page.backend.routes['PUT /tax-rates/new'] = rate('new');
		page.backend.routes['PUT /tax-rates/new/parts'] = [];
		page.submit();
		expect(page.backend.writes().map(({ route }) => route)).toEqual([
			'POST /tax-rates',
			'PUT /tax-rates/new/parts',
			'DELETE /tax-rates/new',
			'PUT /tax-rates/new',
			'PUT /tax-rates/new/parts'
		]);
		expect(page.has('editor')).toBe(false);
	});

	it('finishes a save for the organization it began in when the user switches meanwhile', () => {
		render({
			'POST /tax-rates': () => {
				page.visitor.organization$.next({ id: 'org-2', tenantId: 'tenant-1' });
				return rate('new');
			},
			'PUT /tax-rates/new/parts': new Refusal(400, 'A part is wrong.'),
			'DELETE /tax-rates/new': {}
		});
		fillIn().click('add-part').submit();
		expect(page.backend.writes()[1]).toEqual({
			route: 'PUT /tax-rates/new/parts',
			body: { parts: [written()] }
		});
		expect(page.has('editor')).toBe(false);
		expect(page.text('action-error')).toContain('A part is wrong.');
	});

	it('reads the list again when a half-made save is given up', () => {
		render({
			'POST /tax-rates': rate('new'),
			'PUT /tax-rates/new/parts': new Refusal(400, 'A part is wrong.'),
			'DELETE /tax-rates/new': new Refusal(500)
		});
		fillIn().click('add-part').submit();
		page.backend.routes['GET /tax-rates/pagination'] = listOf(rate('new'));
		page.click('cancel');
		expect(page.has('row-new')).toBe(true);
	});

	it('opens a rate with its parts and writes only the list that changed', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a')),
			'GET /tax-rates/a/parts': [part({ baseFactor: '0.300000' })],
			'PUT /tax-rates/a/parts': []
		});
		page.click('row-a open').type('part-0 posting-key', 'vat-reduced').submit();
		expect(page.backend.writes()).toEqual([
			{
				route: 'PUT /tax-rates/a/parts',
				body: { parts: [written({ baseFactor: 0.3, postingKey: 'vat-reduced' })] }
			}
		]);
	});

	it('writes only the members of a rate that changed, and leaves its parts alone', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a', { providerKey: 'engine' } as Partial<ITaxRate>)),
			'GET /tax-rates/a/parts': [part()],
			'PUT /tax-rates/a': rate('a')
		});
		page.click('row-a open').type('percent', '21').submit();
		expect(page.backend.writes()).toEqual([{ route: 'PUT /tax-rates/a', body: { rate: 0.21, ...owner } }]);
	});

	it('gives a rate its fixed part before it becomes a fixed rate', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a')),
			'GET /tax-rates/a/parts': [],
			'PUT /tax-rates/a/parts': [],
			'PUT /tax-rates/a': rate('a')
		});
		page.click('row-a open')
			.choose('amount-type', 'FIXED')
			.click('add-part')
			.choose('part-0 part-amount-type', 'FIXED')
			.type('part-0 fixed-amount', '2')
			.choose('part-0 fixed-currency', 'CAD')
			.submit();
		expect(page.backend.writes()).toEqual([
			{
				route: 'PUT /tax-rates/a/parts',
				body: { parts: [written({ amountType: 'FIXED', fixedAmount: 2, fixedCurrency: 'CAD' })] }
			},
			{ route: 'PUT /tax-rates/a', body: { amountType: 'FIXED', rate: 0, ...owner } }
		]);
	});

	/** Makes the open rate a fixed one of 2 CAD per unit. */
	const makeFixed = () =>
		page
			.choose('amount-type', 'FIXED')
			.click('add-part')
			.type('part-0 fixed-amount', '2')
			.choose('part-0 fixed-currency', 'CAD');

	it('leaves the parts alone when the API refuses another change of a rate that becomes a fixed one', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a')),
			'GET /tax-rates/a/parts': [],
			'PUT /tax-rates/a/parts': [],
			'PUT /tax-rates/a': new Refusal(409, 'A tax rate exists with this code.')
		});
		page.click('row-a open').type('code', 'TAKEN');
		makeFixed().submit();
		expect(page.backend.writes()).toEqual([{ route: 'PUT /tax-rates/a', body: { code: 'TAKEN', ...owner } }]);
		expect(page.text('editor')).toContain('A tax rate exists with this code.');
	});

	it('puts the parts back when the rate does not become a fixed one after them', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a')),
			'GET /tax-rates/a/parts': [part()],
			'PUT /tax-rates/a/parts': [],
			'PUT /tax-rates/a': new Refusal(400, 'This rate stays as it is.')
		});
		page.click('row-a open').click('part-0 remove-part');
		makeFixed().submit();
		const fixed = written({ amountType: 'FIXED', fixedAmount: 2, fixedCurrency: 'CAD' });
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [fixed] } },
			{ route: 'PUT /tax-rates/a', body: { amountType: 'FIXED', rate: 0, ...owner } },
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [written()] } }
		]);
		expect(page.text('save-error')).toBe('This rate stays as it is.');
	});

	/** Answers a route once with a failure that does not say whether it wrote, and then well. */
	const lostOnce = (answer: unknown) => {
		let calls = 0;
		return () => (calls++ ? answer : new Refusal(504));
	};

	it('puts everything back when no answer came for the last step of a rate that becomes a fixed one', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a')),
			'GET /tax-rates/a/parts': [],
			'PUT /tax-rates/a/parts': [],
			'PUT /tax-rates/a': lostOnce(rate('a'))
		});
		page.click('row-a open');
		makeFixed().submit();
		const fixed = written({ amountType: 'FIXED', fixedAmount: 2, fixedCurrency: 'CAD' });
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [fixed] } },
			{ route: 'PUT /tax-rates/a', body: { amountType: 'FIXED', rate: 0, ...owner } },
			{ route: 'PUT /tax-rates/a', body: { amountType: 'PERCENT', rate: 0.2, ...owner } },
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [] } }
		]);
		expect(page.text('save-error')).toBe('TAX_ENGINE.COMMON.SAVE_FAILED');
	});

	it('says that only a part was saved when the parts cannot be put back either', () => {
		let writes = 0;
		render({
			'GET /tax-rates/pagination': listOf(rate('a')),
			'GET /tax-rates/a/parts': [],
			'PUT /tax-rates/a/parts': () => (writes++ ? new Refusal(500) : []),
			'PUT /tax-rates/a': new Refusal(400, 'This rate stays as it is.')
		});
		page.click('row-a open');
		makeFixed().submit();
		expect(writes).toBe(2);
		expect(page.text('save-error')).toBe('TAX_ENGINE.ERRORS.HALF_SAVED');

		// Nobody knows which parts the API holds now, so the next save states everything and compares nothing.
		page.backend.calls.length = 0;
		page.backend.routes['PUT /tax-rates/a/parts'] = [];
		page.backend.routes['PUT /tax-rates/a'] = rate('a');
		page.submit();
		const whole = expect.objectContaining({ name: 'Rate a', amountType: 'PERCENT', rate: 0.2 });
		const fixed = written({ amountType: 'FIXED', fixedAmount: 2, fixedCurrency: 'CAD' });
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-rates/a', body: whole },
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [fixed] } },
			{ route: 'PUT /tax-rates/a', body: expect.objectContaining({ amountType: 'FIXED', rate: 0 }) }
		]);
		expect(page.has('editor')).toBe(false);

		// And the save after that writes what changed again.
		page.backend.calls.length = 0;
		page.click('row-a open').type('name', 'Other').submit();
		expect(page.backend.writes()).toEqual([{ route: 'PUT /tax-rates/a', body: { name: 'Other', ...owner } }]);
	});

	/** Opens the fixed rate of the list and makes it one of 20 % without parts. */
	const makePercent = () =>
		page.click('row-a open').choose('amount-type', 'PERCENT').type('percent', '20').click('part-0 remove-part');

	it('gives a rate its kind and its percentage back when its new parts are refused', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a', { amountType: 'FIXED', rate: '0.050000' })),
			'GET /tax-rates/a/parts': [part({ amountType: 'FIXED', fixedAmount: '2.000000', fixedCurrency: 'CAD' })],
			'PUT /tax-rates/a/parts': new Refusal(400, 'These parts are wrong.'),
			'PUT /tax-rates/a': rate('a')
		});
		makePercent().submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-rates/a', body: { amountType: 'PERCENT', rate: 0.2, ...owner } },
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [] } },
			{ route: 'PUT /tax-rates/a', body: { amountType: 'FIXED', rate: 0.05, ...owner } }
		]);
		expect(page.text('save-error')).toBe('These parts are wrong.');
	});

	it('puts the parts back too when no answer came for them, since the API may have written them', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a', { amountType: 'FIXED', rate: '0.050000' })),
			'GET /tax-rates/a/parts': [part({ amountType: 'FIXED', fixedAmount: '2.000000', fixedCurrency: 'CAD' })],
			'PUT /tax-rates/a/parts': lostOnce([]),
			'PUT /tax-rates/a': rate('a')
		});
		makePercent().submit();
		const fixed = written({ amountType: 'FIXED', fixedAmount: 2, fixedCurrency: 'CAD' });
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-rates/a', body: { amountType: 'PERCENT', rate: 0.2, ...owner } },
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [] } },
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [fixed] } },
			{ route: 'PUT /tax-rates/a', body: { amountType: 'FIXED', rate: 0.05, ...owner } }
		]);
		expect(page.text('save-error')).toBe('TAX_ENGINE.COMMON.SAVE_FAILED');
	});

	it('takes the fixed part from a rate only after it stopped being a fixed one', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a', { amountType: 'FIXED', rate: 0 })),
			'GET /tax-rates/a/parts': [part({ amountType: 'FIXED', fixedAmount: '2.000000', fixedCurrency: 'CAD' })],
			'PUT /tax-rates/a/parts': [],
			'PUT /tax-rates/a': rate('a')
		});
		page.click('row-a open').choose('amount-type', 'PERCENT').type('percent', '20').click('remove-part').submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-rates/a', body: { amountType: 'PERCENT', rate: 0.2, ...owner } },
			{ route: 'PUT /tax-rates/a/parts', body: { parts: [] } }
		]);
	});

	it('writes 0 % when a fixed rate becomes a zero rate, whatever percentage the API still holds for it', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a', { amountType: 'FIXED', rate: '0.050000' })),
			'GET /tax-rates/a/parts': [],
			'PUT /tax-rates/a': rate('a')
		});
		page.click('row-a open').choose('amount-type', 'PERCENT').type('percent', '0').submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-rates/a', body: { amountType: 'PERCENT', rate: 0, ...owner } }
		]);
	});

	it('leaves the percentage of a fixed rate alone when it stays a fixed one', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a', { amountType: 'FIXED', rate: '0.050000' })),
			'GET /tax-rates/a/parts': [part({ amountType: 'FIXED', fixedAmount: '2.000000', fixedCurrency: 'CAD' })],
			'PUT /tax-rates/a': rate('a')
		});
		page.click('row-a open').type('name', 'Deposit').submit();
		expect(page.backend.writes()).toEqual([{ route: 'PUT /tax-rates/a', body: { name: 'Deposit', ...owner } }]);
	});

	it('says so when the parts of a rate cannot be read, instead of opening it without them', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('a')),
			'GET /tax-rates/a/parts': new Refusal(500)
		});
		page.click('row-a open');
		expect(page.has('editor')).toBe(false);
		expect(page.text('action-error')).toContain('TAX_ENGINE.COMMON.LOAD_FAILED');
	});

	it('restores a rate whose code is used only at another time, and no other', () => {
		const ended = { code: 'VAT', endsAt: '2026-01-01T00:00:00.000Z', deletedAt };
		const current = rate('now', { code: 'VAT', startsAt: '2026-01-01T00:00:00.000Z' });
		render({
			'GET /tax-rates/pagination': listOf(rate('old', ended), rate('twin', { code: 'VAT', deletedAt }), current),
			'PUT /tax-rates/old/recover': {}
		});
		page.tick('show-deleted').click('row-twin recover');
		expect(page.text('action-error')).toContain('TAX_ENGINE.ERRORS.CODE_TAKEN');
		expect(page.backend.writes()).toEqual([]);
		page.click('row-old recover');
		expect(page.backend.writes().map(({ route }) => route)).toEqual(['PUT /tax-rates/old/recover']);
	});

	it('someone who may only view reads the parts and can change nothing', () => {
		render({ 'GET /tax-rates/pagination': listOf(rate('a')), 'GET /tax-rates/a/parts': [part()] }, []);
		expect(page.has('new')).toBe(false);
		page.click('row-a open');
		expect(page.has('part-0')).toBe(true);
		expect(page.has('save')).toBe(false);
		expect(page.has('part-0 remove-part')).toBe(false);
		page.submit();
		expect(page.backend.writes()).toEqual([]);
	});
});
