import { convertToParamMap } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { goodsReceipt, purchaseOrder, refusal } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { inZone, WEST } from '../../testing/zone';
import { PurchasingActionContext } from '../components/purchasing-action-dialog.component';
import { GoodsReceipt } from '../purchasing-ui.types';
import { GoodsReceiptDetailComponent } from './goods-receipt-detail.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

const { GOODS_RECEIPTS_VIEW, GOODS_RECEIPTS_CREATE, PURCHASE_ORDERS_VIEW } = PermissionsEnum;

describe('GoodsReceiptDetailComponent', () => {
	function render(
		receipt: Partial<GoodsReceipt> = {},
		permissions = [GOODS_RECEIPTS_VIEW, GOODS_RECEIPTS_CREATE, PURCHASE_ORDERS_VIEW]
	) {
		const api = {
			receipt: jest.fn((): unknown => of(goodsReceipt(receipt))) as jest.Mock,
			order: jest.fn((): unknown => of(purchaseOrder())) as jest.Mock,
			cancelReceipt: jest.fn(() => of({}))
		};
		return { ...renderPage(GoodsReceiptDetailComponent, { permissions, api, params: { id: 'receipt-1' } }), api };
	}

	it('shows what was counted in, at the cost of the order', () => {
		const { text, find } = render();
		expect(text('receipt-line-receipt-line-1')).toBe('Paper A4 4 1 B-7 €4.20');
		expect(find('order-link')?.getAttribute('href')).toBe('/pages/purchasing/purchase-orders/order-1');
	});

	it('shows the expiry date as the day it names, also west of UTC', () => {
		inZone(WEST, () => {
			const [line] = goodsReceipt().lines ?? [];
			const { text } = render({ lines: [{ ...line, expiresAt: '2027-06-30T00:00:00.000Z' }] });
			expect(text('receipt-line-receipt-line-1')).toContain('2027-06-30');
		});
	});

	it('does not read the order for a user who may not view it', () => {
		const { api, find, text } = render({}, [GOODS_RECEIPTS_VIEW]);
		expect(api.order).not.toHaveBeenCalled();
		expect(find('order-link')).toBeNull();
		expect(text('receipt-line-receipt-line-1')).toBe('Paper A4 4 1 B-7 4.2');
	});

	it('offers to cancel a recorded receipt with the permission to record one, and only once', () => {
		expect(render().find('reverse')).not.toBeNull();
	});

	it.each([
		[{ status: 'CANCELED' as const }, [GOODS_RECEIPTS_VIEW, GOODS_RECEIPTS_CREATE]],
		[{}, [GOODS_RECEIPTS_VIEW]]
	])('does not offer to cancel %p with %p', (receipt, permissions) => {
		expect(render(receipt, permissions).find('reverse')).toBeNull();
	});

	it('cancels with a reason, then shows the receipt as it is now', () => {
		const { fixture, api, click, open, closed, toastr, find } = render({ note: 'Two boxes' });
		click('reverse');
		const { context } = (open.mock.calls[0][1] as { context: { context: PurchasingActionContext } }).context;
		expect(context.field?.hint).toBe('PURCHASING.STEPS.REASON_REPLACES_NOTE');
		context.run('Counted twice').subscribe();
		expect(api.cancelReceipt).toHaveBeenCalledWith('receipt-1', 'Counted twice');

		api.receipt.mockReturnValue(of(goodsReceipt({ status: 'CANCELED' })));
		closed.next('done');
		fixture.detectChanges();
		expect(toastr.success).toHaveBeenCalledWith('PURCHASING.RECEIPTS.CANCELED', { number: 'GR-0001' });
		expect(find('reverse')).toBeNull();
	});

	it('does not show on one receipt the order that answers late for the one before', () => {
		const { fixture, api, find, paramMap } = render();
		const late = new Subject<unknown>();
		api.order.mockReturnValue(late);
		paramMap.next(convertToParamMap({ id: 'receipt-2' }));
		const third = new Subject<unknown>();
		api.receipt.mockReturnValue(third);
		paramMap.next(convertToParamMap({ id: 'receipt-3' }));
		late.next(purchaseOrder());
		third.next(goodsReceipt({ id: 'receipt-3', purchaseOrderId: undefined, purchaseOrder: undefined }));
		fixture.detectChanges();
		expect(find('receipt-line-receipt-line-1')).not.toBeNull();
		expect(find('order-link')).toBeNull();
	});

	it('explains a receipt that is not there', () => {
		const api = { receipt: jest.fn(() => throwError(() => refusal(404))) };
		const { find } = renderPage(GoodsReceiptDetailComponent, {
			permissions: [GOODS_RECEIPTS_VIEW],
			api,
			params: { id: 'x' }
		});
		expect(find('not-found')).not.toBeNull();
	});
});
