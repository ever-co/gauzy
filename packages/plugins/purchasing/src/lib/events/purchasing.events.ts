import { DecimalString, ID, IOutboxWriteInput } from '@gauzy/contracts';
import {
	IGoodsReceipt,
	IGoodsReceiptLine,
	IPurchaseOrder,
	IPurchaseOrderLine,
	PurchaseOrderStatus
} from '../purchasing.types';
import {
	negateQuantity,
	normalizeQuantity,
	openLineQuantity,
	subtractQuantity,
	sumQuantity
} from '../purchasing.quantity';

/**
 * The facts purchasing appends to the platform outbox, and the projection each one carries.
 *
 * The names are `purchasing.<document>.<verb>`, one per lifecycle step the purchasing services perform. A purchase
 * order's placing, cancellation and closure are not here: those are the document engine's `document.purchase_order.*`
 * facts, announced once purchase orders are registered with it.
 *
 * **Every fact that moves what a receiving location waits for carries it.** An order line contributes its open
 * remainder to its location's incoming figure from the moment the order is sent until it is received, closed or
 * cancelled, so each event lists the order lines it concerns with `incomingQuantity`, the remainder after the step,
 * and `incomingChange`, what the step moved it by. A consumer that keeps a running figure adds the change; one that
 * rebuilds the figure reads the remainder. Quantities are in the unit the line was ordered in, which is the unit a
 * receipt moves stock in.
 *
 * A projection names the documents rather than copying them: a consumer that needs a row reads it.
 */

/** The aggregate every purchase order fact is written under, so one order's facts are consumed in order. */
export const PURCHASE_ORDER_AGGREGATE_TYPE = 'PURCHASE_ORDER';

/** The aggregate every goods receipt fact is written under, so a posting is consumed before its reversal. */
export const GOODS_RECEIPT_AGGREGATE_TYPE = 'GOODS_RECEIPT';

/** The fact names, as consumers subscribe to them. */
export const PurchasingEvents = {
	/** The supplier confirmed a sent order, possibly with a revised expected date. */
	PURCHASE_ORDER_CONFIRMED: 'purchasing.purchase_order.confirmed',
	/** Goods arrived: a receipt was posted, or a further line was posted against one. */
	GOODS_RECEIPT_POSTED: 'purchasing.goods_receipt.posted',
	/** A receipt was reversed: its stock was taken back and its order lines' counters given back. */
	GOODS_RECEIPT_REVERSED: 'purchasing.goods_receipt.reversed'
} as const;

/** One of the fact names above. */
export type PurchasingEventName = (typeof PurchasingEvents)[keyof typeof PurchasingEvents];

/**
 * The statuses an order's lines count nothing as incoming in: a draft has not been placed, and a cancelled or closed
 * order abandoned whatever had not arrived.
 */
const STATUSES_WITHOUT_INCOMING: PurchaseOrderStatus[] = [
	PurchaseOrderStatus.DRAFT,
	PurchaseOrderStatus.CANCELED,
	PurchaseOrderStatus.CLOSED
];

/** One order line's contribution to its receiving location's incoming figure, as a fact carries it. */
export interface IPurchaseOrderLineIncoming {
	purchaseOrderId: ID;
	purchaseOrderLineId: ID;
	variantId: ID | null;
	/** The receiving location, which is the order's. */
	warehouseId: ID | null;
	quantity: DecimalString;
	receivedQuantity: DecimalString;
	damagedQuantity: DecimalString;
	/** What the line still waits for once the step is made; zero when its order counts nothing as incoming. */
	incomingQuantity: DecimalString;
	/** What the step moved `incomingQuantity` by: negative for goods that arrived, positive for goods given back. */
	incomingChange: DecimalString;
	expectedAt: string | null;
}

/** The order members a fact reads. */
export type PurchaseOrderFacts = Pick<
	IPurchaseOrder,
	| 'id'
	| 'number'
	| 'vendorId'
	| 'warehouseId'
	| 'status'
	| 'currency'
	| 'grandTotal'
	| 'expectedAt'
	| 'acknowledgedAt'
	| 'version'
	| 'tenantId'
	| 'organizationId'
>;

/** The order line members a fact reads. */
export type PurchaseOrderLineFacts = Pick<
	IPurchaseOrderLine,
	'id' | 'purchaseOrderId' | 'variantId' | 'quantity' | 'receivedQuantity' | 'damagedQuantity' | 'expectedAt'
>;

/** The receipt members a fact reads. */
export type GoodsReceiptFacts = Pick<
	IGoodsReceipt,
	| 'id'
	| 'number'
	| 'purchaseOrderId'
	| 'warehouseId'
	| 'status'
	| 'receivedAt'
	| 'canceledAt'
	| 'version'
	| 'note'
	| 'tenantId'
	| 'organizationId'
>;

/** The receipt line members a fact reads. */
export type GoodsReceiptLineFacts = Pick<
	IGoodsReceiptLine,
	| 'id'
	| 'purchaseOrderLineId'
	| 'variantId'
	| 'quantity'
	| 'damagedQuantity'
	| 'unitCost'
	| 'batchNumber'
	| 'warehouseBinId'
	| 'stockMovementId'
>;

/** What one step moved an order line's two counters by. */
interface ICounterMove {
	receivedQuantity: DecimalString;
	damagedQuantity: DecimalString;
}

/** The move of a step that moved no counter. */
const NO_MOVE: ICounterMove = { receivedQuantity: normalizeQuantity(0), damagedQuantity: normalizeQuantity(0) };

/**
 * Builds the fact of a supplier confirming an order.
 *
 * A confirmation moves no counter, so every line's change is zero; the lines are listed because the confirmation may
 * revise when the goods are expected.
 *
 * @param purchaseOrder The order as the confirmation left it.
 * @param lines Its lines.
 * @returns The outbox row to append.
 */
export function purchaseOrderConfirmedEvent(
	purchaseOrder: PurchaseOrderFacts,
	lines: PurchaseOrderLineFacts[]
): IOutboxWriteInput {
	return {
		name: PurchasingEvents.PURCHASE_ORDER_CONFIRMED,
		aggregateType: PURCHASE_ORDER_AGGREGATE_TYPE,
		aggregateId: purchaseOrder.id,
		data: {
			purchaseOrderId: purchaseOrder.id,
			number: purchaseOrder.number,
			vendorId: purchaseOrder.vendorId ?? null,
			warehouseId: purchaseOrder.warehouseId ?? null,
			status: purchaseOrder.status,
			currency: purchaseOrder.currency,
			grandTotal: purchaseOrder.grandTotal,
			expectedAt: isoOf(purchaseOrder.expectedAt),
			acknowledgedAt: isoOf(purchaseOrder.acknowledgedAt),
			version: purchaseOrder.version,
			lines: lines.map((line) => incomingLineOf(purchaseOrder, line, NO_MOVE))
		},
		tenantId: purchaseOrder.tenantId,
		organizationId: purchaseOrder.organizationId
	};
}

/**
 * Builds the fact of goods arriving: a receipt posted, or a further line posted against one.
 *
 * @param receipt The receipt as the posting left it.
 * @param lines The receipt lines this posting wrote; a further line posted against a receipt lists that line alone.
 * @param orders The orders those lines received against, as the posting left them.
 * @param orderLines The order lines they received against, as the posting left them.
 * @returns The outbox row to append.
 */
export function goodsReceiptPostedEvent(
	receipt: GoodsReceiptFacts,
	lines: GoodsReceiptLineFacts[],
	orders: PurchaseOrderFacts[],
	orderLines: PurchaseOrderLineFacts[]
): IOutboxWriteInput {
	return goodsReceiptEvent(PurchasingEvents.GOODS_RECEIPT_POSTED, receipt, lines, orders, orderLines, 1);
}

/**
 * Builds the fact of a receipt reversed.
 *
 * @param receipt The receipt as the reversal left it.
 * @param lines The receipt lines the reversal took back.
 * @param orders The orders those lines had received against, as the reversal left them.
 * @param orderLines The order lines they had received against, as the reversal left them.
 * @returns The outbox row to append.
 */
export function goodsReceiptReversedEvent(
	receipt: GoodsReceiptFacts,
	lines: GoodsReceiptLineFacts[],
	orders: PurchaseOrderFacts[],
	orderLines: PurchaseOrderLineFacts[]
): IOutboxWriteInput {
	return goodsReceiptEvent(PurchasingEvents.GOODS_RECEIPT_REVERSED, receipt, lines, orders, orderLines, -1);
}

/**
 * @param name The fact.
 * @param receipt The receipt.
 * @param lines The receipt lines the step moved.
 * @param orders The orders behind them.
 * @param orderLines The order lines behind them.
 * @param direction 1 when the step added the lines' quantities to the order lines' counters, -1 when it took them off.
 * @returns The outbox row to append.
 */
function goodsReceiptEvent(
	name: PurchasingEventName,
	receipt: GoodsReceiptFacts,
	lines: GoodsReceiptLineFacts[],
	orders: PurchaseOrderFacts[],
	orderLines: PurchaseOrderLineFacts[],
	direction: 1 | -1
): IOutboxWriteInput {
	const ordersById = new Map(orders.map((order) => [String(order.id), order]));
	const incoming: IPurchaseOrderLineIncoming[] = [];

	for (const orderLine of orderLines) {
		const order = ordersById.get(String(orderLine.purchaseOrderId));

		if (order) {
			incoming.push(incomingLineOf(order, orderLine, counterMoveOf(orderLine, lines, direction)));
		}
	}

	return {
		name,
		aggregateType: GOODS_RECEIPT_AGGREGATE_TYPE,
		aggregateId: receipt.id,
		data: {
			goodsReceiptId: receipt.id,
			number: receipt.number,
			purchaseOrderId: receipt.purchaseOrderId ?? null,
			warehouseId: receipt.warehouseId ?? null,
			status: receipt.status,
			receivedAt: isoOf(receipt.receivedAt),
			canceledAt: isoOf(receipt.canceledAt),
			version: receipt.version,
			note: receipt.note ?? null,
			lines: lines.map(receiptLineOf),
			purchaseOrders: orders.map((order) => ({
				purchaseOrderId: order.id,
				number: order.number,
				status: order.status,
				currency: order.currency,
				version: order.version
			})),
			incoming
		},
		tenantId: receipt.tenantId,
		organizationId: receipt.organizationId
	};
}

/**
 * @param line A receipt line.
 * @returns The line as a fact carries it.
 */
function receiptLineOf(line: GoodsReceiptLineFacts): Record<string, unknown> {
	return {
		goodsReceiptLineId: line.id,
		purchaseOrderLineId: line.purchaseOrderLineId,
		variantId: line.variantId,
		quantity: normalizeQuantity(line.quantity),
		damagedQuantity: normalizeQuantity(line.damagedQuantity),
		unitCost: normalizeQuantity(line.unitCost),
		batchNumber: line.batchNumber ?? null,
		warehouseBinId: line.warehouseBinId ?? null,
		stockMovementId: line.stockMovementId ?? null
	};
}

/**
 * What the receipt lines of one step moved an order line's counters by. A line may be received in several entries
 * (two batches, two bins), so the entries naming it are summed.
 *
 * @param orderLine The order line.
 * @param lines The receipt lines the step moved.
 * @param direction 1 for a posting, -1 for a reversal.
 * @returns The signed move of each counter.
 */
function counterMoveOf(
	orderLine: PurchaseOrderLineFacts,
	lines: GoodsReceiptLineFacts[],
	direction: 1 | -1
): ICounterMove {
	const naming = lines.filter((line) => String(line.purchaseOrderLineId) === String(orderLine.id));
	const received = sumQuantity(naming.map((line) => line.quantity));
	const damaged = sumQuantity(naming.map((line) => line.damagedQuantity));

	if (direction === 1) {
		return { receivedQuantity: received, damagedQuantity: damaged };
	}

	return { receivedQuantity: negateQuantity(received), damagedQuantity: negateQuantity(damaged) };
}

/**
 * One order line's incoming figure after a step, and what the step moved it by.
 *
 * The figure before the step is the line with the step's move taken back off its counters. A step never moves an order
 * into or out of a status that counts nothing as incoming, so the order's status after the step answers for both.
 *
 * @param purchaseOrder The order the line belongs to, as the step left it.
 * @param line The line, as the step left it.
 * @param move What the step moved the line's counters by.
 * @returns The line's contribution.
 */
function incomingLineOf(
	purchaseOrder: PurchaseOrderFacts,
	line: PurchaseOrderLineFacts,
	move: ICounterMove
): IPurchaseOrderLineIncoming {
	const before = {
		quantity: line.quantity,
		receivedQuantity: subtractQuantity(line.receivedQuantity, move.receivedQuantity),
		damagedQuantity: subtractQuantity(line.damagedQuantity, move.damagedQuantity)
	};
	const incomingQuantity = incomingQuantityOf(purchaseOrder, line);

	return {
		purchaseOrderId: purchaseOrder.id,
		purchaseOrderLineId: line.id,
		variantId: line.variantId ?? null,
		warehouseId: purchaseOrder.warehouseId ?? null,
		quantity: normalizeQuantity(line.quantity),
		receivedQuantity: normalizeQuantity(line.receivedQuantity),
		damagedQuantity: normalizeQuantity(line.damagedQuantity),
		incomingQuantity,
		incomingChange: subtractQuantity(incomingQuantity, incomingQuantityOf(purchaseOrder, before)),
		expectedAt: isoOf(line.expectedAt)
	};
}

/**
 * @param purchaseOrder The order a line belongs to.
 * @param line The line's ordered quantity and counters.
 * @returns What the line contributes to its location's incoming figure.
 */
function incomingQuantityOf(
	purchaseOrder: Pick<PurchaseOrderFacts, 'status'>,
	line: Pick<PurchaseOrderLineFacts, 'quantity' | 'receivedQuantity' | 'damagedQuantity'>
): DecimalString {
	if (STATUSES_WITHOUT_INCOMING.includes(purchaseOrder.status)) {
		return normalizeQuantity(0);
	}

	return openLineQuantity(line.quantity, line.receivedQuantity, line.damagedQuantity);
}

/**
 * @param value A date, or a date the database answered as text.
 * @returns The instant as ISO 8601 text, which is what a fact carries; null when there is none.
 */
function isoOf(value: Date | string | null | undefined): string | null {
	if (value === null || value === undefined) {
		return null;
	}

	return new Date(value).toISOString();
}
