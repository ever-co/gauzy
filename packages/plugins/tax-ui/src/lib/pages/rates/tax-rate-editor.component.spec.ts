// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	CountryService: class CountryService {},
	CurrencyService: class CurrencyService {}
}));

import { TaxHarness } from '../../../testing/tax-harness';
import { ITaxRateDraft, newPart, rateDraft } from '../../tax-drafts';
import { TaxRateEditorComponent } from './tax-rate-editor.component';

/** The form of a tax rate. */
describe('TaxRateEditorComponent', () => {
	let form: TaxHarness<TaxRateEditorComponent>;
	let accepted: ITaxRateDraft[];

	function render(value: ITaxRateDraft = rateDraft(), inputs: Record<string, unknown> = {}) {
		accepted = [];
		form = new TaxHarness<TaxRateEditorComponent>().render(
			TaxRateEditorComponent,
			{},
			{ value, categories: [{ value: 'category-1', label: 'Standard' }], ...inputs }
		);
		form.fixture.componentInstance.accept.subscribe((draft) => accepted.push(draft));
	}

	it('hands back what was typed and chosen', () => {
		render();
		form.type('name', 'Québec sales tax')
			.type('code', 'CA-QC-QST')
			.choose('category', 'category-1')
			.choose('direction', 'BOTH')
			.choose('inclusion', 'EXCLUDED')
			.type('percent', '9.975')
			.type('priority', '2')
			.tick('compound')
			.choose('country', 'CA')
			.type('province', 'QC')
			.type('starts', '2026-01-01')
			.submit();
		expect(accepted).toEqual([
			{
				...rateDraft(),
				name: 'Québec sales tax',
				code: 'CA-QC-QST',
				taxCategoryId: 'category-1',
				direction: 'BOTH',
				inclusion: 'EXCLUDED',
				percent: 9.975,
				priority: 2,
				isCompound: true,
				countryCode: 'CA',
				provinceCode: 'QC',
				startsOn: '2026-01-01'
			}
		]);
	});

	it('points at the fields that are missing and hands nothing back', () => {
		render();
		expect(form.has('invalid')).toBe(false);
		form.submit();
		for (const field of ['name', 'category', 'percent']) {
			expect(form.has(`error-tax-rate-${field}`)).toBe(true);
		}
		expect(accepted).toEqual([]);
	});

	it('refuses parts that do not come to 100%', () => {
		render({ ...rateDraft(), name: 'VAT', taxCategoryId: 'category-1', percent: 20 });
		form.click('add-part').type('part-0 share', '60').submit();
		expect(form.text('error-parts')).toBe('TAX_ENGINE.ERRORS.POSITIVE_SHARES');
		form.type('part-0 share', '100').submit();
		expect(accepted).toHaveLength(1);
		expect(accepted[0].parts).toHaveLength(1);
	});

	it('asks for no percentage of a fixed rate, but for a fixed part', () => {
		render({ ...rateDraft(), name: 'Bottle deposit', taxCategoryId: 'category-1' });
		form.choose('amount-type', 'FIXED').submit();
		expect(form.has('percent')).toBe(false);
		expect(form.text('error-parts')).toBe('TAX_ENGINE.ERRORS.FIXED_PART');
	});

	it('warns of a tax line of a fixed rate that would charge nothing', () => {
		render({ ...rateDraft(), name: 'Bottle deposit', taxCategoryId: 'category-1', percent: 20 });
		form.click('add-part');
		expect(form.has('parts-warning')).toBe(false);
		form.choose('amount-type', 'FIXED');
		expect(form.text('parts-warning')).toBe('TAX_ENGINE.PARTS.IDLE_SHARE');
		form.choose('part-0 part-amount-type', 'FIXED');
		expect(form.has('parts-warning')).toBe(false);
		form.choose('part-0 part-amount-type', 'PERCENT').choose('part-0 part-type', 'BASE');
		expect(form.has('parts-warning')).toBe(false);
	});

	it.each([
		[5, false],
		[0, true]
	])('of a fixed rate the API holds with %i %%, a share gets the warning: %p', (percent, warned) => {
		const parts = [newPart(50, 'FIXED'), newPart(50)];
		render({ ...rateDraft(), id: 'rate-1', amountType: 'FIXED', percent, parts });
		expect(form.has('parts-warning')).toBe(warned);
	});

	it('looks at what the API holds now, not at what the form was opened with, after a save in part', () => {
		const draft = { ...rateDraft(), id: 'rate-1', amountType: 'FIXED' as const, percent: 20, parts: [newPart()] };
		render(draft, { stored: { ...draft, percent: 0 } });
		expect(form.has('parts-warning')).toBe(true);
	});

	it('ties the error of a select to its input', () => {
		render();
		const input = () =>
			(form.element('category')?.nativeElement as HTMLElement).querySelector('input') as HTMLInputElement;
		expect(input().getAttribute('aria-invalid')).toBe('false');
		form.submit();
		expect(input().getAttribute('aria-invalid')).toBe('true');
		const note = input().getAttribute('aria-describedby') as string;
		expect(document.getElementById(note)?.textContent).toContain('TAX_ENGINE.ERRORS.REQUIRED');
	});

	it('warns that a rate without a place never applies, unless it is the default one', () => {
		render();
		expect(form.text('unreachable')).toBe('TAX_ENGINE.RATES.UNREACHABLE');
		form.tick('default');
		expect(form.has('unreachable')).toBe(false);
		form.tick('default', false).choose('country', 'CA');
		expect(form.has('unreachable')).toBe(false);
		form.type('postal-pattern', 'H.*');
		expect(form.has('unreachable')).toBe(true);
		form.type('province', 'QC');
		expect(form.has('unreachable')).toBe(false);
	});

	it('names the region of a rate that has one', () => {
		render({ ...rateDraft(), regionId: 'region-1' });
		expect(form.has('region')).toBe(true);
	});

	it.each([
		['while it saves', { saving: true }],
		['for someone who may only view', { readOnly: true }]
	])('is locked %s', (_, inputs) => {
		render({ ...rateDraft(), name: 'VAT', taxCategoryId: 'category-1', percent: 20 }, inputs);
		expect(form.element('name')?.nativeElement.closest('fieldset').disabled).toBe(true);
		expect(form.has('add-part')).toBe(false);
		form.submit();
		expect(accepted).toEqual([]);
	});
});
