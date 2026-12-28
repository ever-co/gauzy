// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	CountryService: class CountryService {},
	CurrencyService: class CurrencyService {}
}));

import { TaxHarness } from '../../../testing/tax-harness';
import { ITaxRegimeDraft, regimeDraft } from '../../tax-drafts';
import { ITaxRate } from '../../tax-ui.models';
import { TaxRegimeEditorComponent } from './tax-regime-editor.component';

/** The form of a tax regime. */
describe('TaxRegimeEditorComponent', () => {
	const rates = [
		{ id: 'general', name: 'VAT', code: 'VAT', regimeMemberships: [] },
		{ id: 'export', name: 'Export', regimeMemberships: [{ taxRegimeId: 'regime-9', taxRateId: 'export' }] }
	] as unknown as ITaxRate[];
	let form: TaxHarness<TaxRegimeEditorComponent>;
	let accepted: ITaxRegimeDraft[];

	function render(value: ITaxRegimeDraft = regimeDraft(), inputs: Record<string, unknown> = {}) {
		accepted = [];
		form = new TaxHarness<TaxRegimeEditorComponent>().render(
			TaxRegimeEditorComponent,
			{},
			{ value, rates, ...inputs }
		);
		form.fixture.componentInstance.accept.subscribe((draft) => accepted.push(draft));
	}

	it('hands back what was typed and chosen', () => {
		render();
		form.type('name', 'Export')
			.type('code', 'EXPORT')
			.type('priority', '5')
			.type('description', 'Goods that leave the country')
			.tick('requires-registration')
			.choose('rates', ['export'])
			.choose('country', 'CA')
			.type('ends', '2027-01-01')
			.submit();
		expect(accepted).toEqual([
			{
				...regimeDraft(),
				name: 'Export',
				code: 'EXPORT',
				priority: 5,
				description: 'Goods that leave the country',
				requiresPartyTaxRegistration: true,
				rateIds: ['export'],
				countryCode: 'CA',
				endsOn: '2027-01-01'
			}
		]);
	});

	it('needs a name, a code and at least one rate', () => {
		render();
		form.submit();
		for (const field of ['name', 'code', 'rates']) {
			expect(form.has(`error-tax-regime-${field}`)).toBe(true);
		}
		expect(accepted).toEqual([]);
	});

	it('names the rates that would stop applying to every document', () => {
		render();
		form.choose('rates', ['export']);
		expect(form.has('narrowed')).toBe(false);
		form.choose('rates', ['export', 'general']);
		expect(form.has('narrowed')).toBe(true);
		form.choose('rates', null);
		expect(form.has('narrowed')).toBe(false);
	});

	it('says that a regime without a place is used only where it is assigned', () => {
		render();
		expect(form.text('unreachable')).toBe('TAX_ENGINE.REGIMES.UNREACHABLE');
		form.choose('country', 'CA');
		expect(form.has('unreachable')).toBe(false);
	});

	it('is locked for someone who may only view', () => {
		render({ ...regimeDraft(), name: 'Export', code: 'EXPORT', rateIds: ['export'] }, { readOnly: true });
		expect(form.has('save')).toBe(false);
		form.submit();
		expect(accepted).toEqual([]);
	});
});
