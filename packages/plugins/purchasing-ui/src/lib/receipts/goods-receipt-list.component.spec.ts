import { of } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { goodsReceipt } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { GoodsReceiptListComponent } from './goods-receipt-list.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

describe('GoodsReceiptListComponent', () => {
	function render(permissions: PermissionsEnum[], items = [goodsReceipt()]) {
		const api = { receipts: jest.fn(() => of({ items, total: items.length })) };
		return { ...renderPage(GoodsReceiptListComponent, { permissions, api }), api };
	}

	it('lists the receipts of the organization with the order each belongs to', () => {
		const { api, text, find } = render([PermissionsEnum.GOODS_RECEIPTS_VIEW, PermissionsEnum.PURCHASE_ORDERS_VIEW]);
		expect(api.receipts).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), {
			take: 25,
			skip: 0
		});
		expect(text('receipt-receipt-1')).toBe(
			'GR-0001 PO-0001 Main warehouse 2026-12-20 PURCHASING.STATUS.RECEIPT.POSTED'
		);
		expect(
			[...(find('receipt-receipt-1')?.querySelectorAll('a') ?? [])].map((link) => link.getAttribute('href'))
		).toEqual(['/pages/purchasing/receipts/receipt-1', '/pages/purchasing/purchase-orders/order-1']);
	});

	it('names the order without a link for a user who may not open it', () => {
		const { find, text } = render([PermissionsEnum.GOODS_RECEIPTS_VIEW]);
		expect(text('receipt-receipt-1')).toContain('PO-0001');
		expect(find('receipt-receipt-1')?.querySelectorAll('a')).toHaveLength(1);
	});

	it('narrows to a warehouse', () => {
		const { api, page } = render([PermissionsEnum.GOODS_RECEIPTS_VIEW]);
		page.list.narrow({ warehouseId: 'warehouse-1' });
		expect(api.receipts).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseId: 'warehouse-1' }), {
			take: 25,
			skip: 0
		});
	});

	it('says that nothing was received yet', () => {
		expect(render([PermissionsEnum.GOODS_RECEIPTS_VIEW], []).text('empty')).toBe('PURCHASING.RECEIPTS.EMPTY');
	});
});
