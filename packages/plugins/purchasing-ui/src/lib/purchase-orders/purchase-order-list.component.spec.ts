import { of, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { purchaseOrder, refusal } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { inZone, WEST } from '../../testing/zone';
import { PurchaseOrderListComponent } from './purchase-order-list.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

describe('PurchaseOrderListComponent', () => {
	const orders = (
		items = [purchaseOrder({ grandTotal: '1234.500000', expectedAt: '2027-01-05T00:00:00.000Z' })],
		total = items.length
	) => jest.fn(() => of({ items, total }));
	const view = [PermissionsEnum.PURCHASE_ORDERS_VIEW];

	it('lists the orders of the organization, with their amounts in their own currency', () => {
		const api = { orders: orders() };
		const { text, find } = renderPage(PurchaseOrderListComponent, { permissions: view, api });
		expect(api.orders).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), {
			take: 25,
			skip: 0
		});
		const row = text('order-order-1');
		expect(row).toContain('PO-0001');
		expect(row).toContain('Acme Paper');
		expect(row).toContain('Main warehouse');
		expect(row).toContain('PURCHASING.STATUS.ORDER.DRAFT');
		expect(row).toContain('2027-01-05');
		expect(row).toContain('€1,234.50');
		expect(find('order-order-1')?.querySelector('a')?.getAttribute('href')).toBe(
			'/pages/purchasing/purchase-orders/order-1'
		);
	});

	it('shows the expected date as the day it names, also west of UTC', () => {
		inZone(WEST, () => {
			const { text } = renderPage(PurchaseOrderListComponent, { permissions: view, api: { orders: orders() } });
			expect(text('order-order-1')).toContain('2027-01-05');
		});
	});

	it('offers a new order only with the permission to create one', () => {
		expect(
			renderPage(PurchaseOrderListComponent, { permissions: view, api: { orders: orders() } }).find('new-order')
		).toBeNull();
	});

	it('opens the form for a new order', () => {
		const { find } = renderPage(PurchaseOrderListComponent, {
			permissions: [...view, PermissionsEnum.PURCHASE_ORDERS_CREATE],
			api: { orders: orders() }
		});
		expect(find('new-order')?.getAttribute('href')).toBe('/pages/purchasing/purchase-orders/new');
	});

	it('narrows the list from its first page on, and says when nothing matches', () => {
		const api = { orders: orders([purchaseOrder()], 60) };
		const { fixture, page, type, text } = renderPage(PurchaseOrderListComponent, { permissions: view, api });
		page.list.goTo(25);
		expect(api.orders).toHaveBeenLastCalledWith(expect.anything(), { take: 25, skip: 25 });

		api.orders.mockReturnValue(of({ items: [], total: 0 }));
		type('filter-number', ' PO-0009 ');
		expect(api.orders).toHaveBeenLastCalledWith(expect.objectContaining({ number: 'PO-0009' }), {
			take: 25,
			skip: 0
		});
		expect(text('empty')).toBe('PURCHASING.FILTERS.NO_MATCH');

		page.list.reset();
		fixture.detectChanges();
		expect(text('empty')).toBe('PURCHASING.ORDERS.EMPTY');
	});

	it('starts over for another organization', () => {
		const api = { orders: orders() };
		const { page, store } = renderPage(PurchaseOrderListComponent, { permissions: view, api });
		page.list.narrow({ status: 'SENT' });
		store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1' });
		expect(api.orders).toHaveBeenLastCalledWith(
			{ organizationId: 'org-2', number: '', status: null, vendorId: null },
			{ take: 25, skip: 0 }
		);
	});

	it('says that the list could not be loaded, and tries again', () => {
		const api = { orders: jest.fn(() => throwError(() => refusal(500))) as jest.Mock };
		const { find, click } = renderPage(PurchaseOrderListComponent, { permissions: view, api });
		expect(find('load-error')).not.toBeNull();
		api.orders.mockReturnValue(of({ items: [purchaseOrder()], total: 1 }));
		click('retry');
		expect(find('load-error')).toBeNull();
		expect(find('order-order-1')).not.toBeNull();
	});
});
