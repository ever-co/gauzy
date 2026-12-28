import { BehaviorSubject, of, throwError } from 'rxjs';
import { IOrderReturn } from '../../models/returns.model';
import {
	apiError,
	lookupMock,
	orderBrief,
	orderReturn,
	pageOf,
	renderPage,
	returnLine,
	returnReason,
	storeWith,
	textOf,
	VIEW_PERMISSIONS
} from '../../testing/returns-fixtures';
import { ReturnsListComponent } from './returns-list.component';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

describe('ReturnsListComponent', () => {
	function setup(returns = jest.fn(() => of(pageOf(orderReturn())))) {
		const api = { returns, reasons: jest.fn(() => of(pageOf(returnReason()))) };
		const lookup = { ...lookupMock(), orders: jest.fn(() => of(new Map([['order-1', orderBrief()]]))) };
		const store = storeWith(VIEW_PERMISSIONS);
		return { api, lookup, store, page: renderPage(ReturnsListComponent, { api, lookup, store }) };
	}

	it('shows each return with its order, customer, reason and how much arrived', () => {
		const record = orderReturn({
			status: 'PARTIALLY_RECEIVED',
			refundAmount: '12.500000',
			lines: [
				returnLine({ receivedQuantity: '1.000000', damagedQuantity: '1.000000' }),
				returnLine({ id: 'line-2', quantity: '2.000000' })
			]
		});
		const { page, api, lookup } = setup(jest.fn(() => of(pageOf(record))));
		expect(api.returns).toHaveBeenCalledWith({ status: '', skip: 0, take: 20 });
		expect(lookup.orders).toHaveBeenCalledWith(['order-1']);
		const cells = Array.from(page.find('return-return-1')?.querySelectorAll('th, td') ?? [], textOf);
		expect(cells).toEqual([
			'RET-0012',
			'Partly received',
			'SO-1042',
			'Ada Lovelace',
			'Too small',
			'2 of 5',
			'$12.50',
			'Dec 20, 2026'
		]);
		const link = page.find('return-return-1')?.querySelector('a');
		expect(link?.getAttribute('href')).toBe('/pages/sales/returns/return-1');
	});

	it('narrows the list to one state, from its first page', async () => {
		const { page, api } = setup();
		// The select takes its first value a moment after it is drawn.
		await page.fixture.whenStable();
		page.fixture.detectChanges();
		expect(page.text('status-filter')).toBe('Any state');
		page.find('status-filter')?.querySelector<HTMLElement>('button')?.click();
		page.fixture.detectChanges();
		const options = Array.from(document.querySelectorAll<HTMLElement>('nb-option'));
		options.find((option) => textOf(option) === 'Rejected')?.click();
		page.fixture.detectChanges();
		expect(api.returns).toHaveBeenLastCalledWith({ status: 'REJECTED', skip: 0, take: 20 });
	});

	it('turns the pages', () => {
		const { page, api } = setup(jest.fn(() => of({ items: [orderReturn()], total: 45 })));
		expect(page.text('range')).toBe('1–20 of 45');
		page.click('next');
		expect(api.returns).toHaveBeenLastCalledWith({ status: '', skip: 20, take: 20 });
		page.click('next');
		expect(page.text('range')).toBe('41–45 of 45');
		page.click('next');
		expect(api.returns).toHaveBeenCalledTimes(3);
	});

	it('reads again when another organization is selected', () => {
		const { page, api, store } = setup();
		(store.selectedOrganization$ as BehaviorSubject<object>).next({ id: 'organization-2', tenantId: 'tenant-1' });
		page.fixture.detectChanges();
		expect(api.returns).toHaveBeenCalledTimes(2);
	});

	it('says so when there are none', () => {
		const { page } = setup(jest.fn(() => of(pageOf<IOrderReturn>())));
		expect(page.text('empty')).toContain('No returns yet.');
	});

	it('says that returns are off, and offers another try only for a failure', () => {
		const off = setup(jest.fn(() => throwError(() => apiError(404, undefined, 'Cannot GET /api/order-returns'))));
		expect(off.page.text('notice')).toContain('Returns are switched off here.');
		expect(off.page.find('retry')).toBeNull();
	});

	it('does not leave the rows of one page under the number of another that could not be read', () => {
		const returns = jest.fn(() => of({ items: [orderReturn()], total: 45 }));
		const { page } = setup(returns);
		returns.mockReturnValueOnce(throwError(() => apiError(500)) as never);
		page.click('next');
		expect(page.text('notice')).toContain('This could not be loaded.');
		expect(page.find('return-return-1')).toBeNull();
		page.click('retry');
		expect(returns).toHaveBeenLastCalledWith({ status: '', skip: 20, take: 20 });
		expect(page.text('range')).toBe('21–40 of 45');
	});

	it('keeps the rows when the same page could not be read again', () => {
		const returns = jest.fn(() => of(pageOf(orderReturn())));
		const { page } = setup(returns);
		returns.mockReturnValueOnce(throwError(() => apiError(500)) as never);
		page.click('refresh');
		expect(page.text('notice')).toContain('This could not be loaded.');
		expect(page.find('return-return-1')).not.toBeNull();
	});

	it('tries again after a failure', () => {
		const returns = jest.fn(() => throwError(() => apiError(500)));
		const { page } = setup(returns as never);
		expect(page.text('notice')).toContain('This could not be loaded.');
		returns.mockReturnValueOnce(of(pageOf(orderReturn())) as never);
		page.click('retry');
		expect(page.find('notice')).toBeNull();
		expect(page.find('return-return-1')).not.toBeNull();
	});
});
