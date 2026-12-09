import { GoodsReceiptStatus, PurchaseOrderStatus } from '../purchasing.types';
import {
	GOODS_RECEIPT_AGGREGATE_TYPE,
	goodsReceiptPostedEvent,
	goodsReceiptReversedEvent,
	GoodsReceiptFacts,
	GoodsReceiptLineFacts,
	PURCHASE_ORDER_AGGREGATE_TYPE,
	purchaseOrderConfirmedEvent,
	PurchaseOrderFacts,
	PurchaseOrderLineFacts,
	PurchasingEvents
} from './purchasing.events';

const TENANT = '00000000-0000-4000-8000-00000000000a';
const ORG = '00000000-0000-4000-8000-0000000000a1';
const WAREHOUSE = '00000000-0000-4000-8000-0000000001a1';
const ORDER = '00000000-0000-4000-8000-0000000002a1';
const OTHER_ORDER = '00000000-0000-4000-8000-0000000002a2';
const LINE_A = '00000000-0000-4000-8000-0000000003a1';
const LINE_B = '00000000-0000-4000-8000-0000000003b1';
const OTHER_LINE = '00000000-0000-4000-8000-0000000003c1';
const RECEIPT = '00000000-0000-4000-8000-0000000005a1';

const order = (overrides: Partial<PurchaseOrderFacts> = {}): PurchaseOrderFacts => ({
	id: ORDER,
	number: 'PO-1',
	vendorId: '00000000-0000-4000-8000-0000000000f1',
	warehouseId: WAREHOUSE,
	status: PurchaseOrderStatus.PARTIALLY_RECEIVED,
	currency: 'USD' as never,
	grandTotal: '35.00',
	expectedAt: new Date('2026-12-01T00:00:00.000Z'),
	acknowledgedAt: undefined,
	version: 5,
	tenantId: TENANT,
	organizationId: ORG,
	...overrides
});

const orderLine = (overrides: Partial<PurchaseOrderLineFacts> = {}): PurchaseOrderLineFacts => ({
	id: LINE_A,
	purchaseOrderId: ORDER,
	variantId: '00000000-0000-4000-8000-0000000004a1',
	quantity: '10',
	receivedQuantity: '0',
	damagedQuantity: '0',
	expectedAt: undefined,
	...overrides
});

const receipt = (overrides: Partial<GoodsReceiptFacts> = {}): GoodsReceiptFacts => ({
	id: RECEIPT,
	number: 'GR-1',
	purchaseOrderId: ORDER,
	warehouseId: WAREHOUSE,
	status: GoodsReceiptStatus.POSTED,
	receivedAt: new Date('2026-11-29T09:00:00.000Z'),
	canceledAt: undefined,
	version: 1,
	note: undefined,
	tenantId: TENANT,
	organizationId: ORG,
	...overrides
});

const receiptLine = (overrides: Partial<GoodsReceiptLineFacts> = {}): GoodsReceiptLineFacts => ({
	id: '00000000-0000-4000-8000-0000000008a1',
	purchaseOrderLineId: LINE_A,
	variantId: '00000000-0000-4000-8000-0000000004a1',
	quantity: '4',
	damagedQuantity: '0',
	unitCost: '2.00',
	batchNumber: undefined,
	warehouseBinId: undefined,
	stockMovementId: '00000000-0000-4000-8000-0000000009a1',
	...overrides
});

const incomingOf = (event: { data: unknown }) => (event.data as { incoming: Array<Record<string, unknown>> }).incoming;

describe('purchasing.purchase_order.confirmed', () => {
	it('names the order under its own aggregate and lists every line with what it still waits for', () => {
		const event = purchaseOrderConfirmedEvent(
			order({ status: PurchaseOrderStatus.ACKNOWLEDGED, acknowledgedAt: new Date('2026-11-29T10:00:00.000Z') }),
			[orderLine(), orderLine({ id: LINE_B, quantity: '5', expectedAt: new Date('2026-12-03T00:00:00.000Z') })]
		);

		expect(event).toEqual(
			expect.objectContaining({
				name: 'purchasing.purchase_order.confirmed',
				aggregateType: PURCHASE_ORDER_AGGREGATE_TYPE,
				aggregateId: ORDER,
				tenantId: TENANT,
				organizationId: ORG
			})
		);
		expect(event.data).toEqual(
			expect.objectContaining({
				purchaseOrderId: ORDER,
				number: 'PO-1',
				status: PurchaseOrderStatus.ACKNOWLEDGED,
				warehouseId: WAREHOUSE,
				expectedAt: '2026-12-01T00:00:00.000Z',
				acknowledgedAt: '2026-11-29T10:00:00.000Z',
				version: 5
			})
		);
		expect((event.data as { lines: unknown[] }).lines).toEqual([
			expect.objectContaining({
				purchaseOrderLineId: LINE_A,
				incomingQuantity: '10.000000',
				incomingChange: '0.000000'
			}),
			expect.objectContaining({
				purchaseOrderLineId: LINE_B,
				warehouseId: WAREHOUSE,
				incomingQuantity: '5.000000',
				incomingChange: '0.000000',
				expectedAt: '2026-12-03T00:00:00.000Z'
			})
		]);
	});
});

describe('purchasing.goods_receipt.posted', () => {
	it('takes what arrived, good or damaged, off the incoming figure of the order line it arrived against', () => {
		const event = goodsReceiptPostedEvent(
			receipt(),
			[receiptLine({ quantity: '4', damagedQuantity: '1' })],
			[order()],
			[orderLine({ receivedQuantity: '4', damagedQuantity: '1' })]
		);

		expect(event.name).toBe(PurchasingEvents.GOODS_RECEIPT_POSTED);
		expect(event.aggregateType).toBe(GOODS_RECEIPT_AGGREGATE_TYPE);
		expect(event.aggregateId).toBe(RECEIPT);
		expect(incomingOf(event)).toEqual([
			expect.objectContaining({
				purchaseOrderId: ORDER,
				purchaseOrderLineId: LINE_A,
				receivedQuantity: '4.000000',
				damagedQuantity: '1.000000',
				incomingQuantity: '5.000000',
				incomingChange: '-5.000000'
			})
		]);
		expect(event.data).toEqual(
			expect.objectContaining({
				goodsReceiptId: RECEIPT,
				number: 'GR-1',
				status: GoodsReceiptStatus.POSTED,
				receivedAt: '2026-11-29T09:00:00.000Z',
				purchaseOrders: [
					{
						purchaseOrderId: ORDER,
						number: 'PO-1',
						status: PurchaseOrderStatus.PARTIALLY_RECEIVED,
						currency: 'USD',
						version: 5
					}
				]
			})
		);
	});

	it('sums the entries that name one order line, such as two batches of one delivery', () => {
		const event = goodsReceiptPostedEvent(
			receipt(),
			[
				receiptLine({ quantity: '3' }),
				receiptLine({ id: '00000000-0000-4000-8000-0000000008a2', quantity: '2' })
			],
			[order()],
			[orderLine({ receivedQuantity: '5' })]
		);

		expect(incomingOf(event)).toEqual([
			expect.objectContaining({ incomingQuantity: '5.000000', incomingChange: '-5.000000' })
		]);
		expect((event.data as { lines: unknown[] }).lines).toHaveLength(2);
	});

	it('moves the incoming figure only by what the line still waited for when it is received past its quantity', () => {
		// 9 of 10 were in; 2 more arrive within the allowance: the line waited for 1, so the figure moves by 1.
		const event = goodsReceiptPostedEvent(
			receipt(),
			[receiptLine({ quantity: '2' })],
			[order({ status: PurchaseOrderStatus.RECEIVED })],
			[orderLine({ receivedQuantity: '11' })]
		);

		expect(incomingOf(event)).toEqual([
			expect.objectContaining({ incomingQuantity: '0.000000', incomingChange: '-1.000000' })
		]);
	});

	it('lists the lines of every order a consolidated receipt received against', () => {
		const event = goodsReceiptPostedEvent(
			receipt({ purchaseOrderId: undefined }),
			[
				receiptLine({ quantity: '4' }),
				receiptLine({
					id: '00000000-0000-4000-8000-0000000008a3',
					purchaseOrderLineId: OTHER_LINE,
					quantity: '3'
				})
			],
			[order(), order({ id: OTHER_ORDER, number: 'PO-2', status: PurchaseOrderStatus.RECEIVED })],
			[
				orderLine({ receivedQuantity: '4' }),
				orderLine({ id: OTHER_LINE, purchaseOrderId: OTHER_ORDER, quantity: '3', receivedQuantity: '3' })
			]
		);

		expect((event.data as { purchaseOrderId: unknown }).purchaseOrderId).toBeNull();
		expect(incomingOf(event)).toEqual([
			expect.objectContaining({
				purchaseOrderId: ORDER,
				incomingQuantity: '6.000000',
				incomingChange: '-4.000000'
			}),
			expect.objectContaining({
				purchaseOrderId: OTHER_ORDER,
				incomingQuantity: '0.000000',
				incomingChange: '-3.000000'
			})
		]);
	});
});

describe('purchasing.goods_receipt.reversed', () => {
	it('gives what the receipt had taken back to the incoming figure', () => {
		const event = goodsReceiptReversedEvent(
			receipt({
				status: GoodsReceiptStatus.CANCELED,
				canceledAt: new Date('2026-11-30T08:00:00.000Z'),
				version: 2,
				note: 'Wrong pallet'
			}),
			[receiptLine({ quantity: '4', damagedQuantity: '1' })],
			[order({ status: PurchaseOrderStatus.SENT })],
			[orderLine({ receivedQuantity: '0', damagedQuantity: '0' })]
		);

		expect(event.name).toBe(PurchasingEvents.GOODS_RECEIPT_REVERSED);
		expect(event.data).toEqual(
			expect.objectContaining({
				status: GoodsReceiptStatus.CANCELED,
				canceledAt: '2026-11-30T08:00:00.000Z',
				version: 2,
				note: 'Wrong pallet'
			})
		);
		expect(incomingOf(event)).toEqual([
			expect.objectContaining({ incomingQuantity: '10.000000', incomingChange: '5.000000' })
		]);
	});

	it('gives nothing back to the incoming figure of a closed order, whose remainder was abandoned', () => {
		const event = goodsReceiptReversedEvent(
			receipt({ status: GoodsReceiptStatus.CANCELED, version: 2 }),
			[receiptLine({ quantity: '4' })],
			[order({ status: PurchaseOrderStatus.CLOSED })],
			[orderLine({ receivedQuantity: '0' })]
		);

		expect(incomingOf(event)).toEqual([
			expect.objectContaining({ incomingQuantity: '0.000000', incomingChange: '0.000000' })
		]);
	});
});
