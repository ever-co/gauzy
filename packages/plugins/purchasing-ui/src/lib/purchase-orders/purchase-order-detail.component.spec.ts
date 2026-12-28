import { convertToParamMap } from '@angular/router';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { orderFlow, orderLine, purchaseOrder, refusal } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { inZone, WEST } from '../../testing/zone';
import {
	PurchasingActionContext,
	PurchasingActionDialogComponent
} from '../components/purchasing-action-dialog.component';
import { PurchaseOrder } from '../purchasing-ui.types';
import { ReceiveDialogComponent } from '../receipts/receive-dialog.component';
import { PurchaseOrderDetailComponent } from './purchase-order-detail.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

const {
	PURCHASE_ORDERS_VIEW,
	PURCHASE_ORDERS_EDIT,
	PURCHASE_ORDERS_APPROVE,
	PURCHASE_ORDERS_SEND,
	GOODS_RECEIPTS_CREATE,
	GOODS_RECEIPTS_VIEW
} = PermissionsEnum;
const EVERYTHING = [
	PURCHASE_ORDERS_VIEW,
	PURCHASE_ORDERS_EDIT,
	PURCHASE_ORDERS_APPROVE,
	PURCHASE_ORDERS_SEND,
	GOODS_RECEIPTS_CREATE,
	GOODS_RECEIPTS_VIEW
];
const BUTTONS = ['approve', 'send', 'receive', 'acknowledge', 'edit', 'close', 'cancel', 'delete'];

describe('PurchaseOrderDetailComponent', () => {
	function render(order: Partial<PurchaseOrder> = {}, permissions = EVERYTHING, flow = orderFlow()) {
		const api = {
			order: jest.fn((): unknown => of(purchaseOrder(order))) as jest.Mock,
			orderFlow: jest.fn((): unknown => of(flow)) as jest.Mock,
			stepOrder: jest.fn(() => of({})),
			deleteOrder: jest.fn(() => of({}))
		};
		const rendered = renderPage(PurchaseOrderDetailComponent, { permissions, api, params: { id: 'order-1' } });
		const buttons = () => BUTTONS.filter((name) => rendered.find(name));
		const asked = () =>
			(rendered.open.mock.calls.at(-1)?.[1] as { context: { context: PurchasingActionContext } }).context.context;
		return { ...rendered, api, buttons, asked };
	}

	it.each([
		['DRAFT', ['approve', 'edit', 'cancel', 'delete']],
		['SENT', ['receive', 'acknowledge', 'cancel']],
		['ACKNOWLEDGED', ['receive']],
		['PARTIALLY_RECEIVED', ['receive', 'close']],
		['RECEIVED', ['close']],
		['CLOSED', []],
		['CANCELED', []]
	] as const)('offers for a %s order what the API takes', (status, buttons) => {
		expect(render({ status }).buttons()).toEqual(buttons);
	});

	it('offers to send once the draft is approved, and says that no email goes out', () => {
		const { buttons, text, click, asked } = render({ approvedAt: '2026-12-20T00:00:00.000Z' });
		expect(buttons()).toEqual(['send', 'edit', 'cancel', 'delete']);
		expect(text('draft-notice')).toBe('PURCHASING.ORDERS.READY_TO_SEND');
		click('send');
		expect(asked()).toMatchObject({ text: 'PURCHASING.STEPS.SEND', confirm: 'PURCHASING.ACTIONS.SEND' });
	});

	it('shows the expected date as the day it names, also west of UTC', () => {
		inZone(WEST, () => {
			const { fixture } = render({ expectedAt: '2027-01-05T00:00:00.000Z' });
			expect(fixture.nativeElement.textContent).toContain('2027-01-05');
		});
	});

	it('says that a draft needs an approval first', () => {
		expect(render().text('draft-notice')).toBe('PURCHASING.ORDERS.NEEDS_APPROVAL');
	});

	it.each([
		[[PURCHASE_ORDERS_VIEW], []],
		[[PURCHASE_ORDERS_VIEW, PURCHASE_ORDERS_APPROVE], ['approve']],
		[
			[PURCHASE_ORDERS_VIEW, PURCHASE_ORDERS_EDIT],
			['edit', 'cancel', 'delete']
		]
	])('offers for a draft to a user with %s only %s', (permissions, buttons) => {
		expect(render({}, permissions).buttons()).toEqual(buttons);
	});

	it('takes a step on the version shown, then shows the order as it is now', () => {
		const { fixture, api, click, open, asked, closed, toastr, buttons } = render();
		click('approve');
		expect(open.mock.calls[0][0]).toBe(PurchasingActionDialogComponent);
		asked().run('Fine').subscribe();
		expect(api.stepOrder).toHaveBeenCalledWith('order-1', 3, 'approve', 'Fine');

		api.order.mockReturnValue(of(purchaseOrder({ approvedAt: '2026-12-20T00:00:00.000Z', version: 4 })));
		closed.next('done');
		fixture.detectChanges();
		expect(toastr.success).toHaveBeenCalledWith('PURCHASING.ORDERS.SAVED', { number: 'PO-0001' });
		expect(buttons()).toEqual(['send', 'edit', 'cancel', 'delete']);
	});

	it('reads the order again after a refused step, and says nothing was done', () => {
		const { api, click, closed, toastr } = render();
		click('approve');
		closed.next('refused');
		expect(api.order).toHaveBeenCalledTimes(2);
		expect(toastr.success).not.toHaveBeenCalled();
	});

	it('asks for a reason only where the API keeps one, and warns that it replaces the note', () => {
		const { click, asked } = render({ note: 'Call first' });
		click('cancel');
		expect(asked()).toMatchObject({
			danger: true,
			field: { label: 'PURCHASING.FIELDS.REASON', hint: 'PURCHASING.STEPS.REASON_REPLACES_NOTE' }
		});
		click('approve');
		expect(asked().field).toBeUndefined();
	});

	it('leaves for the list once a draft is deleted', () => {
		const { api, click, asked, closed, navigateByUrl } = render();
		click('delete');
		asked().run(undefined).subscribe();
		expect(api.deleteOrder).toHaveBeenCalledWith('order-1');
		closed.next('done');
		expect(navigateByUrl).toHaveBeenCalledWith('/pages/purchasing/purchase-orders');
		expect(api.order).toHaveBeenCalledTimes(1);
	});

	it('opens the receipt for the order, and shows what arrived after it is recorded', () => {
		const { fixture, api, click, open, closed, text } = render({ status: 'SENT' });
		click('receive');
		const [dialog, options] = open.mock.calls[0] as unknown as [unknown, { context: { context: unknown } }];
		expect(dialog).toBe(ReceiveDialogComponent);
		expect(options.context.context).toMatchObject({ order: { id: 'order-1' }, scope: { organizationId: 'org-1' } });

		api.order.mockReturnValue(
			of(
				purchaseOrder({
					status: 'PARTIALLY_RECEIVED',
					lines: [orderLine('a', { receivedQuantity: '6.000000', damagedQuantity: '1.000000' })]
				})
			)
		);
		closed.next('done');
		fixture.detectChanges();
		expect(text('received')).toBe('6');
		expect(text('damaged')).toBe('1');
		expect(text('open')).toBe('3');
	});

	it('shows the open quantity the API answers: nothing once the order has ended', () => {
		const flow = orderFlow({
			lines: [
				{
					purchaseOrderLineId: 'a',
					variantId: 'variant-a',
					quantity: '10.000000',
					receivedQuantity: '4.000000',
					damagedQuantity: '0.000000',
					billedQuantity: '0.000000',
					openQuantity: '0.000000'
				}
			]
		});
		const { text } = render(
			{ status: 'CLOSED', lines: [orderLine('a', { receivedQuantity: '4.000000' })] },
			EVERYTHING,
			flow
		);
		expect(text('open')).toBe('0');
	});

	it('lists the receipts and bills of the order, and counts the bills the user may not view', () => {
		const flow = orderFlow({
			receipts: [
				{
					goodsReceiptId: 'receipt-1',
					number: 'GR-0001',
					status: 'POSTED',
					receivedAt: '2026-12-20T00:00:00.000Z',
					lines: [
						{ purchaseOrderLineId: 'a', quantity: '1.500000', damagedQuantity: '0.000000' },
						{ purchaseOrderLineId: 'b', quantity: '2.250000', damagedQuantity: '1.000000' }
					]
				}
			],
			bills: [
				{
					invoiceId: 'invoice-1',
					invoiceNumber: 42,
					status: 'SENT',
					lines: [{ purchaseOrderLineId: 'a', quantity: '3.000000' }]
				}
			],
			hiddenBillCount: 2
		});
		const { text, find } = render({ status: 'PARTIALLY_RECEIVED' }, EVERYTHING, flow);
		expect(text('flow-receipt-receipt-1')).toContain('GR-0001');
		expect(text('flow-receipt-receipt-1')).toContain('3.75 1');
		expect(find('flow-receipt-receipt-1')?.querySelector('a')?.getAttribute('href')).toBe(
			'/pages/purchasing/receipts/receipt-1'
		);
		expect(text('flow-bill-invoice-1')).toContain('42');
		expect(find('hidden-bills')).not.toBeNull();
	});

	it('links no receipt for a user who may not open it', () => {
		const receipts = [
			{
				goodsReceiptId: 'receipt-1',
				number: 'GR-0001',
				status: 'POSTED' as const,
				receivedAt: '2026-12-20T00:00:00.000Z',
				lines: []
			}
		];
		const { find } = render({ status: 'SENT' }, [PURCHASE_ORDERS_VIEW], orderFlow({ receipts }));
		expect(find('flow-receipt-receipt-1')?.querySelector('a')).toBeNull();
	});

	it('forgets the receipts of one order when another is opened', () => {
		const receipts = [
			{
				goodsReceiptId: 'receipt-1',
				number: 'GR-0001',
				status: 'POSTED' as const,
				receivedAt: '2026-12-20T00:00:00.000Z',
				lines: []
			}
		];
		const { fixture, api, find, paramMap } = render({ status: 'SENT' }, EVERYTHING, orderFlow({ receipts }));
		expect(find('flow-receipt-receipt-1')).not.toBeNull();
		api.order.mockReturnValue(of(purchaseOrder({ id: 'order-2' })));
		api.orderFlow.mockReturnValue(NEVER);
		paramMap.next(convertToParamMap({ id: 'order-2' }));
		fixture.detectChanges();
		expect(find('lines')).not.toBeNull();
		expect(find('flow-receipt-receipt-1')).toBeNull();
	});

	it.each([
		['answers', (flow$: Subject<unknown>, flow: unknown) => flow$.next(flow)],
		['fails', (flow$: Subject<unknown>) => flow$.error(refusal(500))]
	])('does not show on one order what %s late for the one before', (_, end) => {
		const { fixture, api, find, paramMap } = render({ status: 'SENT' });
		const late = new Subject<unknown>();
		api.orderFlow.mockReturnValue(late);
		paramMap.next(convertToParamMap({ id: 'order-2' }));
		const third = new Subject<unknown>();
		api.order.mockReturnValue(third);
		api.orderFlow.mockReturnValue(NEVER);
		paramMap.next(convertToParamMap({ id: 'order-3' }));
		const [receipt] = [
			{ goodsReceiptId: 'receipt-1', number: 'GR-0001', status: 'POSTED', receivedAt: '2026-12-20', lines: [] }
		];
		end(late, { ...orderFlow(), receipts: [receipt] });
		third.next(purchaseOrder({ id: 'order-3' }));
		fixture.detectChanges();
		expect(find('lines')).not.toBeNull();
		expect(find('flow-receipt-receipt-1')).toBeNull();
		expect(find('flow-error')).toBeNull();
	});

	it.each(['CLOSED', 'CANCELED'] as const)('waits for nothing on a %s order, also without its receipts', (status) => {
		const api = {
			order: jest.fn(() =>
				of(purchaseOrder({ status, lines: [orderLine('a', { receivedQuantity: '4.000000' })] }))
			),
			orderFlow: jest.fn(() => throwError(() => refusal(500)))
		};
		const { text } = renderPage(PurchaseOrderDetailComponent, {
			permissions: EVERYTHING,
			api,
			params: { id: 'order-1' }
		});
		expect(text('open')).toBe('0');
	});

	it('still shows the order when its receipts and bills cannot be read', () => {
		const api = {
			order: jest.fn(() => of(purchaseOrder())),
			orderFlow: jest.fn(() => throwError(() => refusal(500)))
		};
		const { find } = renderPage(PurchaseOrderDetailComponent, {
			permissions: EVERYTHING,
			api,
			params: { id: 'order-1' }
		});
		expect(find('lines')).not.toBeNull();
		expect(find('flow-error')).not.toBeNull();
	});

	it.each([
		[404, 'not-found'],
		[403, 'forbidden'],
		[500, 'load-error']
	])('explains a %s instead of an order', (status, notice) => {
		const api = { order: jest.fn(() => throwError(() => refusal(status))), orderFlow: jest.fn() };
		const { find } = renderPage(PurchaseOrderDetailComponent, {
			permissions: EVERYTHING,
			api,
			params: { id: 'order-1' }
		});
		expect(find(notice)).not.toBeNull();
		expect(find('lines')).toBeNull();
		expect(api.orderFlow).not.toHaveBeenCalled();
	});
});
