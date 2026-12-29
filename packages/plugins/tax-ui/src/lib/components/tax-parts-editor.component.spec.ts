// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	CountryService: class CountryService {},
	CurrencyService: class CurrencyService {}
}));

import { TaxHarness } from '../../testing/tax-harness';
import { ITaxPartDraft, newPart } from '../tax-drafts';
import { TaxPartsEditorComponent } from './tax-parts-editor.component';

/** The list of parts inside the rate form. */
describe('TaxPartsEditorComponent', () => {
	let editor: TaxHarness<TaxPartsEditorComponent>;
	let parts: ITaxPartDraft[];

	/** Renders the list and feeds every edit back, as the rate form does. */
	function render(initial: ITaxPartDraft[], inputs: Record<string, unknown> = {}) {
		parts = initial;
		editor = new TaxHarness<TaxPartsEditorComponent>().render(
			TaxPartsEditorComponent,
			{},
			{ parts: initial, ...inputs }
		);
		editor.fixture.componentInstance.edit.subscribe((edited) => {
			parts = edited;
			editor.fixture.componentRef.setInput('parts', edited);
		});
	}

	it('says what a rate without parts is', () => {
		render([]);
		expect(editor.has('no-parts')).toBe(true);
		expect(editor.has('share-totals')).toBe(false);
	});

	it('starts with the whole rate and gives a further part what is left', () => {
		render([]);
		editor.click('add-part');
		expect(parts).toEqual([newPart(100)]);
		editor.type('part-0 share', '60').click('add-part');
		expect(parts.map(({ share }) => share)).toEqual([60, 40]);
		editor.click('add-part');
		expect(parts[2].share).toBeNull();
		editor.type('part-0 share', '85.7').click('part-2 remove-part').click('part-1 remove-part').click('add-part');
		expect(parts[1].share).toBe(14.3);
	});

	it('starts a part of a fixed rate as a fixed amount: a share of such a rate charges nothing', () => {
		render([], { amountType: 'FIXED' });
		editor.click('add-part');
		expect(parts).toEqual([newPart(100, 'FIXED')]);
		expect(editor.has('part-0 fixed-amount')).toBe(true);
	});

	it('changes one part and leaves the others alone', () => {
		render([newPart(60), newPart(40)]);
		editor.type('part-1 base', '30').type('part-1 part-label', 'Local').type('part-1 posting-key', 'vat-local');
		expect(parts).toEqual([newPart(60), { ...newPart(40), base: 30, label: 'Local', postingKey: 'vat-local' }]);
		editor.choose('part-0 part-type', 'BASE');
		expect(parts[0].partType).toBe('BASE');
	});

	it('names the negative side of the shares only where there is one', () => {
		render([newPart(100)]);
		expect(editor.text('share-totals')).toBe('TAX_ENGINE.PARTS.TOTALS');
		editor.click('add-part').type('part-1 share', '-100');
		expect(editor.text('share-totals')).toBe('TAX_ENGINE.PARTS.TOTALS_SIGNED');
	});

	it('orders and removes parts', () => {
		render([newPart(50), newPart(30), newPart(20)]);
		expect(editor.element('part-0 move-up')?.nativeElement.disabled).toBe(true);
		expect(editor.element('part-2 move-down')?.nativeElement.disabled).toBe(true);
		editor.click('part-2 move-up');
		expect(parts.map(({ share }) => share)).toEqual([50, 20, 30]);
		editor.click('part-0 remove-part');
		expect(parts.map(({ share }) => share)).toEqual([20, 30]);
	});

	it('asks for an amount and a currency only for a fixed amount', () => {
		render([newPart()]);
		expect(editor.has('part-0 fixed-amount')).toBe(false);
		editor.choose('part-0 part-amount-type', 'FIXED');
		editor.type('part-0 fixed-amount', '2.5').choose('part-0 fixed-currency', 'CAD');
		expect(parts[0]).toMatchObject({ amountType: 'FIXED', fixedAmount: 2.5, fixedCurrency: 'CAD' });
	});

	it('shows what is wrong with a part and with the whole list once asked to', () => {
		render([newPart(null)]);
		expect(editor.has('error-tax-part-0-share')).toBe(false);
		editor.fixture.componentRef.setInput('showErrors', true);
		editor.fixture.componentRef.setInput('error', 'TAX_ENGINE.ERRORS.PARTS');
		editor.settle();
		expect(editor.text('error-tax-part-0-share')).toBe('TAX_ENGINE.ERRORS.SHARE');
		expect(editor.text('error-parts')).toBe('TAX_ENGINE.ERRORS.PARTS');
	});

	it('offers no action while it is locked', () => {
		render([newPart(60), newPart(40)], { disabled: true });
		for (const mark of ['add-part', 'part-0 move-down', 'part-0 remove-part']) {
			expect(editor.has(mark)).toBe(false);
		}
		expect(editor.has('share-totals')).toBe(true);
	});
});
