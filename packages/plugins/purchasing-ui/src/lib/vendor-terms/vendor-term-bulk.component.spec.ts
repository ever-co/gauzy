import { of, Subject, throwError } from 'rxjs';
import { refusal } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { VendorTermBulkComponent } from './vendor-term-bulk.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

describe('VendorTermBulkComponent', () => {
	function render() {
		const api = { saveTerms: jest.fn((): unknown => of([])) as jest.Mock };
		const rendered = renderPage(VendorTermBulkComponent, { api });
		const row = (index: number, variantId: string, cost: string) => {
			rendered.page.change(rendered.page.rows()[index].key, { variantId });
			rendered.fixture.detectChanges();
			rendered.type('bulk-cost', cost, index);
		};
		return { ...rendered, api, row };
	}

	it('sends every filled row as a term of the vendor, and only what was typed', () => {
		const { api, page, row, type, click, navigateByUrl, toastr } = render();
		page.pickVendor('vendor-1');
		row(0, 'variant-a', '0,90');
		row(2, 'variant-b', '1.10');
		type('bulk-min', '100', 2);
		type('bulk-lead', '5', 2);
		click('bulk-save');
		const shared = { organizationId: 'org-1', tenantId: 'tenant-1', vendorId: 'vendor-1', currency: 'USD' };
		expect(api.saveTerms).toHaveBeenCalledWith([
			{ ...shared, variantId: 'variant-a', unitCost: '0.9', minQuantity: '0' },
			{ ...shared, variantId: 'variant-b', unitCost: '1.1', minQuantity: '100', leadTimeDays: 5 }
		]);
		expect(toastr.success).toHaveBeenCalledWith('PURCHASING.TERMS.BULK_SAVED', { count: 2 });
		expect(navigateByUrl).toHaveBeenCalledWith('/pages/purchasing/vendor-terms');
	});

	it('takes the currency of the vendor, but not over one the user chose', () => {
		const { page } = render();
		expect(page.currency()).toBe('EUR');
		page.pickVendor('vendor-1');
		expect(page.currency()).toBe('USD');
		// A vendor without a currency of its own does not inherit the one of the vendor before.
		page.pickVendor('vendor-2');
		expect(page.currency()).toBe('EUR');
		page.currency.set('CHF');
		page.pickVendor('vendor-1');
		expect(page.currency()).toBe('CHF');
	});

	it('says what is missing before anything is sent', () => {
		const { api, click, text } = render();
		click('bulk-save');
		expect(api.saveTerms).not.toHaveBeenCalled();
		expect(text('bulk-problems')).toBe('PURCHASING.VALIDATION.BULK_HEADER PURCHASING.VALIDATION.NO_LINE');
	});

	it('refuses the same product and quantity twice, where the later row would replace the earlier', () => {
		const { api, page, row, type, click, text } = render();
		page.pickVendor('vendor-1');
		row(0, 'variant-a', '1');
		row(1, 'variant-a', '2');
		click('bulk-save');
		expect(text('bulk-problems')).toBe('PURCHASING.VALIDATION.BULK_DUPLICATE');
		type('bulk-min', ' ', 1);
		click('bulk-save');
		expect(text('bulk-problems')).toBe('PURCHASING.VALIDATION.BULK_DUPLICATE');
		type('bulk-min', '50', 1);
		click('bulk-save');
		expect(api.saveTerms).toHaveBeenCalledTimes(1);
	});

	it('keeps what is typed for another organization when a save of the one before is answered', () => {
		const { api, fixture, store, page, row, click, find, navigateByUrl } = render();
		const saved$ = new Subject<unknown>();
		api.saveTerms.mockReturnValue(saved$);
		page.pickVendor('vendor-1');
		row(0, 'variant-a', '1');
		click('bulk-save');
		store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1', currency: 'CHF' });
		fixture.detectChanges();
		saved$.next([]);
		expect(navigateByUrl).not.toHaveBeenCalled();
		expect((find('bulk-save') as HTMLButtonElement).disabled).toBe(false);
	});

	it('tells that rows may be saved although one was refused', () => {
		const { api, page, row, click, text, find } = render();
		api.saveTerms.mockReturnValue(throwError(() => refusal(409, 'VENDOR_TERM_OVERLAP: the band is taken')));
		page.pickVendor('vendor-1');
		row(0, 'variant-a', '1');
		click('bulk-save');
		expect(text('error')).toContain('PURCHASING.ERRORS.VENDOR_TERM_OVERLAP');
		expect(find('partly-saved')).not.toBeNull();
		expect((find('bulk-save') as HTMLButtonElement).disabled).toBe(false);
	});
});
