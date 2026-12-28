import { of, Subject, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { refusal, vendorTerm } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { inZone, WEST } from '../../testing/zone';
import { PurchasingActionContext } from '../components/purchasing-action-dialog.component';
import { VendorTermListComponent } from './vendor-term-list.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

const { VENDOR_TERMS_VIEW, VENDOR_TERMS_EDIT } = PermissionsEnum;

describe('VendorTermListComponent', () => {
	function render(permissions = [VENDOR_TERMS_VIEW, VENDOR_TERMS_EDIT], items = [vendorTerm()]) {
		const api = {
			terms: jest.fn(() => of({ items, total: items.length })),
			createTerm: jest.fn((): unknown => of({})) as jest.Mock,
			updateTerm: jest.fn((): unknown => of({})) as jest.Mock,
			deleteTerm: jest.fn(() => of({}))
		};
		const rendered = renderPage(VendorTermListComponent, { permissions, api });
		rendered.fixture.detectChanges();
		return { ...rendered, api };
	}

	it('lists the terms of the organization with the product and the price', () => {
		const { api, text } = render();
		expect(api.terms).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), {
			take: 25,
			skip: 0
		});
		const row = text('term-term-1');
		expect(row).toContain('Acme Paper Paper A4 €0.90 100 12 case 5');
		expect(row).toContain('PURCHASING.STATUS.TERM.ACTIVE');
	});

	it('only shows the terms to a user who may not change them', () => {
		const { find } = render([VENDOR_TERMS_VIEW]);
		expect(['new-term', 'bulk', 'edit-term', 'remove-term'].filter((name) => find(name))).toEqual([]);
	});

	it('writes a new term and shows the list again', () => {
		const { fixture, api, click, type, find, toastr } = render();
		click('new-term');
		const form = fixture.debugElement.query((node) => node.name === 'ngx-vendor-term-form').componentInstance;
		form.pickVendor('vendor-1');
		form.change({ variantId: 'variant-b' });
		fixture.detectChanges();
		type('term-price', '1,25');
		click('term-save');
		expect(api.createTerm).toHaveBeenCalledWith({
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			vendorId: 'vendor-1',
			variantId: 'variant-b',
			currency: 'USD',
			unitCost: '1.25',
			minQuantity: '0',
			priority: 100,
			status: 'ACTIVE'
		});
		expect(toastr.success).toHaveBeenCalledWith('PURCHASING.TERMS.SAVED');
		expect(find('term-form')).toBeNull();
		expect(api.terms).toHaveBeenCalledTimes(2);
	});

	it('changes a term, clears a field that was emptied, and leaves the others to whoever changes them', () => {
		const { api, click, type } = render();
		click('edit-term');
		type('term-discount', '');
		type('term-pack-label', '');
		click('term-save');
		expect(api.updateTerm).toHaveBeenCalledWith('term-1', { discountPercent: null, packLabel: null });
	});

	it('sends nothing when nothing was changed', () => {
		const { api, click, find } = render();
		click('edit-term');
		click('term-save');
		expect(api.updateTerm).not.toHaveBeenCalled();
		expect(find('term-form')).toBeNull();
	});

	it('takes the currency of the vendor, but not over one the user chose', () => {
		const { fixture, click } = render();
		click('new-term');
		const form = fixture.debugElement.query((node) => node.name === 'ngx-vendor-term-form').componentInstance;
		expect(form.values().currency).toBe('EUR');
		form.pickVendor('vendor-1');
		expect(form.values().currency).toBe('USD');
		// A vendor without a currency of its own does not inherit the one of the vendor before.
		form.pickVendor('vendor-2');
		expect(form.values().currency).toBe('EUR');
		form.change({ currency: 'CHF' });
		form.pickVendor('vendor-1');
		expect(form.values().currency).toBe('CHF');
	});

	it('shows the validity dates as the days they name, also west of UTC', () => {
		inZone(WEST, () => {
			const { text } = render(undefined, [
				vendorTerm({ startsAt: '2027-01-01T00:00:00.000Z', endsAt: '2027-12-31T00:00:00.000Z' })
			]);
			expect(text('term-term-1')).toContain('2027-01-01 – 2027-12-31');
		});
	});

	it('sends no incomplete term, and says what is missing', () => {
		const { api, click, find } = render();
		click('new-term');
		click('term-save');
		expect(api.createTerm).not.toHaveBeenCalled();
		expect(find('term-problems')).not.toBeNull();
		expect(find('term-price')?.getAttribute('aria-invalid')).toBe('true');
	});

	it('shows a refusal in the form, which stays open', () => {
		const { api, click, type, text } = render();
		api.updateTerm.mockReturnValue(throwError(() => refusal(409, 'VENDOR_TERM_OVERLAP: the band is taken')));
		click('edit-term');
		type('term-min', '50');
		click('term-save');
		expect(text('error')).toBe('PURCHASING.ERRORS.VENDOR_TERM_OVERLAP the band is taken');
	});

	it('keeps the form of a price open until its save is answered', () => {
		const { fixture, api, click, type, find } = render(undefined, [vendorTerm(), vendorTerm({ id: 'term-2' })]);
		const saved$ = new Subject<unknown>();
		api.updateTerm.mockReturnValue(saved$);
		const isOff = () =>
			['new-term', 'edit-term', 'remove-term'].map((name) => (find(name) as HTMLButtonElement).disabled);
		click('edit-term');
		type('term-min', '50');
		expect(isOff()).toEqual([false, false, false]);
		click('term-save');
		expect(isOff()).toEqual([true, true, true]);
		saved$.error(refusal(500));
		fixture.detectChanges();
		expect(isOff()).toEqual([false, false, false]);
	});

	it('does not close the form of another organization when a save of the one before is answered', () => {
		const { fixture, api, click, type, find, store, toastr } = render();
		const saved$ = new Subject<unknown>();
		api.updateTerm.mockReturnValue(saved$);
		click('edit-term');
		type('term-min', '50');
		click('term-save');
		store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1', currency: 'CHF' });
		fixture.detectChanges();
		click('new-term');
		saved$.next({});
		fixture.detectChanges();
		expect(find('term-form')).not.toBeNull();
		expect(toastr.success).not.toHaveBeenCalled();
	});

	it.each([
		['refused', true],
		['done', false]
	])('after a removal that was %s, the form of the same price is open: %s', (result, isOpen) => {
		const { fixture, click, closed, find } = render();
		click('edit-term');
		click('remove-term');
		closed.next(result);
		fixture.detectChanges();
		expect(!!find('term-form')).toBe(isOpen);
	});

	it('says that the validity dates of a term stay as they are', () => {
		const { click, find } = render(undefined, [vendorTerm({ endsAt: '2027-12-31T00:00:00.000Z' })]);
		click('edit-term');
		expect(find('term-window')).not.toBeNull();
	});

	it('removes a term after asking', () => {
		const { api, click, open, closed, toastr } = render();
		click('remove-term');
		const { context } = (open.mock.calls[0][1] as { context: { context: PurchasingActionContext } }).context;
		expect(context.params).toEqual({ vendor: 'Acme Paper', product: 'Paper A4' });
		context.run(undefined).subscribe();
		expect(api.deleteTerm).toHaveBeenCalledWith('term-1');
		closed.next('done');
		expect(toastr.success).toHaveBeenCalledWith('PURCHASING.TERMS.REMOVED');
		expect(api.terms).toHaveBeenCalledTimes(2);
	});
});
