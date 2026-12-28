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
import { ITaxRate, ITaxRegime, ITaxRegimeRate } from '../../tax-ui.models';
import { TaxRegimesPageComponent } from './tax-regimes-page.component';

const owner = { organizationId: 'org-1', tenantId: 'tenant-1' };
const deletedAt = '2026-05-01T00:00:00.000Z';

const regime = (id: string, overrides: Partial<ITaxRegime> = {}): ITaxRegime => ({
	id,
	name: `Regime ${id}`,
	code: id.toUpperCase(),
	priority: 0,
	requiresPartyTaxRegistration: false,
	countryCode: 'CA',
	...overrides
});

const member = (taxRegimeId: string, taxRateId: string): ITaxRegimeRate => ({ taxRegimeId, taxRateId });

const rate = (id: string, ...regimes: string[]) =>
	({ id, name: `Rate ${id}`, regimeMemberships: regimes.map((of) => member(of, id)) }) as ITaxRate;

const listOf = <T>(...items: T[]) => ({ items, total: items.length });

/** Settings → Tax regimes. */
describe('TaxRegimesPageComponent', () => {
	let page: TaxHarness<TaxRegimesPageComponent>;

	function render(routes: TaxRoutes, permissions = [PermissionsEnum.TAX_REGIMES_EDIT]) {
		page = new TaxHarness();
		page.visitor.permissions = permissions;
		return page.render(TaxRegimesPageComponent, {
			'GET /tax-regimes/pagination': listOf(regime('a')),
			'GET /tax-rates/pagination': listOf(rate('one', 'a'), rate('two')),
			...routes
		});
	}

	it('lists each regime with its rates and where it applies', () => {
		render({
			'GET /tax-regimes/pagination': listOf(
				regime('a', { requiresPartyTaxRegistration: true }),
				regime('b', { countryCode: null })
			),
			'GET /tax-rates/pagination': listOf(rate('one', 'a'), rate('two', 'a', 'b'), {
				...rate('gone', 'a'),
				deletedAt
			})
		});
		expect(page.text('row-a regime-rates')).toBe('Rate one, Rate two');
		expect(page.text('row-b regime-rates')).toBe('Rate two');
		expect(page.text('row-a')).toContain('TAX_ENGINE.REGIMES.REGISTERED_ONLY');
		expect(page.text('row-b')).toContain('TAX_ENGINE.REGIMES.ASSIGNED_ONLY');
	});

	it('creates a regime and then gives it its rates', () => {
		render({ 'POST /tax-regimes': regime('new'), 'PUT /tax-regimes/new/rates': [] });
		page.click('new')
			.type('name', 'Export')
			.type('code', 'EXPORT')
			.choose('country', 'CA')
			.choose('rates', ['one', 'two'])
			.submit();
		expect(page.backend.writes()).toEqual([
			{
				route: 'POST /tax-regimes',
				body: {
					name: 'Export',
					code: 'EXPORT',
					countryCode: 'CA',
					priority: 0,
					requiresPartyTaxRegistration: false,
					...owner
				}
			},
			{ route: 'PUT /tax-regimes/new/rates', body: { taxRateIds: ['one', 'two'] } }
		]);
		expect(page.has('editor')).toBe(false);
	});

	it('deletes a new regime again when its rates are refused: without one it stops the documents it matches', () => {
		render({
			'POST /tax-regimes': regime('new'),
			'PUT /tax-regimes/new/rates': new Refusal(400, 'TAX_REGIME_RATE: that rate is not yours.'),
			'DELETE /tax-regimes/new': {}
		});
		page.click('new').type('name', 'Export').type('code', 'EXPORT').choose('rates', ['one']).submit();
		expect(page.text('save-error')).toBe('That rate is not yours.');
		expect(page.backend.writes().at(-1)?.route).toBe('DELETE /tax-regimes/new');
	});

	it('takes the change of a regime back when its rates are refused', () => {
		render({
			'GET /tax-regimes/a/rates': [member('a', 'one')],
			'PUT /tax-regimes/a': regime('a'),
			'PUT /tax-regimes/a/rates': new Refusal(400, 'TAX_REGIME_RATE: that rate is not yours.')
		});
		page.click('row-a open').type('priority', '3').choose('rates', ['two']).submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-regimes/a', body: { priority: 3, ...owner } },
			{ route: 'PUT /tax-regimes/a/rates', body: { taxRateIds: ['two'] } },
			{ route: 'PUT /tax-regimes/a', body: { priority: 0, ...owner } }
		]);
	});

	it('does not create the regime twice when it could not be deleted again', () => {
		render({
			'POST /tax-regimes': regime('new'),
			'PUT /tax-regimes/new/rates': new Refusal(400, 'TAX_REGIME_RATE: that rate is not yours.'),
			'DELETE /tax-regimes/new': new Refusal(500)
		});
		page.click('new').type('name', 'Export').type('code', 'EXPORT').choose('rates', ['one']).submit();
		expect(page.text('save-error')).toBe('TAX_ENGINE.ERRORS.HALF_SAVED');
		page.backend.routes['PUT /tax-regimes/new'] = regime('new');
		page.backend.routes['PUT /tax-regimes/new/rates'] = [];
		page.submit();
		expect(page.backend.writes().map(({ route }) => route)).toEqual([
			'POST /tax-regimes',
			'PUT /tax-regimes/new/rates',
			'DELETE /tax-regimes/new',
			'PUT /tax-regimes/new',
			'PUT /tax-regimes/new/rates'
		]);
	});

	it('keeps a new regime when no answer came for its rates: deleted, it would hold them back everywhere', () => {
		render({ 'POST /tax-regimes': regime('new'), 'PUT /tax-regimes/new/rates': new Refusal(504) });
		page.click('new').type('name', 'Export').type('code', 'EXPORT').choose('rates', ['one']).submit();
		expect(page.backend.writes().map(({ route }) => route)).toEqual([
			'POST /tax-regimes',
			'PUT /tax-regimes/new/rates'
		]);
		expect(page.text('save-error')).toBe('TAX_ENGINE.ERRORS.HALF_SAVED');
		expect(page.text('editor')).toContain('TAX_ENGINE.REGIMES.EDIT_TITLE');
	});

	it('puts the rates of a regime back too when no answer came for them', () => {
		let calls = 0;
		render({
			'GET /tax-regimes/a/rates': [member('a', 'one')],
			'PUT /tax-regimes/a': regime('a'),
			'PUT /tax-regimes/a/rates': () => (calls++ ? [] : new Refusal(504))
		});
		page.click('row-a open').type('priority', '3').choose('rates', ['two']).submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-regimes/a', body: { priority: 3, ...owner } },
			{ route: 'PUT /tax-regimes/a/rates', body: { taxRateIds: ['two'] } },
			{ route: 'PUT /tax-regimes/a/rates', body: { taxRateIds: ['one'] } },
			{ route: 'PUT /tax-regimes/a', body: { priority: 0, ...owner } }
		]);
		expect(page.text('save-error')).toBe('TAX_ENGINE.COMMON.SAVE_FAILED');
	});

	it('says what a delete does to the rates of a regime before it asks', () => {
		render({});
		page.click('row-a delete');
		expect(page.text('row-a')).toContain('TAX_ENGINE.REGIMES.CONFIRM_DELETE');
	});

	it('opens a regime with its rates and writes only the part that changed', () => {
		render({
			'GET /tax-regimes/a/rates': [member('a', 'one')],
			'PUT /tax-regimes/a/rates': [],
			'PUT /tax-regimes/a': regime('a')
		});
		page.click('row-a open').choose('rates', ['one', 'two']).submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-regimes/a/rates', body: { taxRateIds: ['one', 'two'] } }
		]);
		page.backend.calls.length = 0;
		page.click('row-a open').type('priority', '3').submit();
		expect(page.backend.writes()).toEqual([{ route: 'PUT /tax-regimes/a', body: { priority: 3, ...owner } }]);
	});

	it('leaves out a deleted rate, which the API would refuse to take back', () => {
		render({
			'GET /tax-rates/pagination': listOf(rate('one', 'a'), rate('two'), { ...rate('gone', 'a'), deletedAt }),
			'GET /tax-regimes/a/rates': [member('a', 'one'), member('a', 'gone')],
			'PUT /tax-regimes/a/rates': []
		});
		page.click('row-a open')
			.choose('rates', [...page.fixture.componentInstance.editing()!.rateIds, 'two'])
			.submit();
		expect(page.backend.writes()[0].body).toEqual({ taxRateIds: ['one', 'two'] });
	});

	it('keeps a rate that someone added to the regime after the page was read', () => {
		render({
			'GET /tax-regimes/a/rates': [member('a', 'one'), member('a', 'newer')],
			'PUT /tax-regimes/a/rates': []
		});
		page.click('row-a open')
			.choose('rates', [...page.fixture.componentInstance.editing()!.rateIds, 'two'])
			.submit();
		expect(page.backend.writes()[0].body).toEqual({ taxRateIds: ['one', 'newer', 'two'] });
	});

	it('keeps the rates of a regime for someone who may not read rates', () => {
		render({
			'GET /tax-rates/pagination': new Refusal(403),
			'GET /tax-regimes/a/rates': [member('a', 'one')],
			'PUT /tax-regimes/a': regime('a')
		});
		page.click('row-a open').type('name', 'Exports').submit();
		expect(page.backend.writes()).toEqual([{ route: 'PUT /tax-regimes/a', body: { name: 'Exports', ...owner } }]);
	});

	it('deletes and restores, and does not restore one whose code is in use again', () => {
		render({
			'GET /tax-regimes/pagination': listOf(regime('a'), regime('old', { code: 'A', deletedAt })),
			'DELETE /tax-regimes/a': {}
		});
		page.tick('show-deleted').click('row-old recover');
		expect(page.text('action-error')).toContain('TAX_ENGINE.ERRORS.CODE_TAKEN');
		page.click('row-a delete').click('row-a confirm-delete');
		expect(page.backend.writes().map(({ route }) => route)).toEqual(['DELETE /tax-regimes/a']);
	});

	it('someone who may only view changes nothing', () => {
		render({ 'GET /tax-regimes/a/rates': [member('a', 'one')] }, []);
		expect(page.has('new')).toBe(false);
		expect(page.has('row-a delete')).toBe(false);
		page.click('row-a open');
		expect(page.has('save')).toBe(false);
	});
});
