import { ID, IWarehouse } from '@gauzy/contracts';

/**
 * The records of the returns API (`@gauzy/plugin-returns`) as its routes answer them. Quantities and amounts are exact
 * decimals, written as text.
 */
export type DecimalText = string;

export const ORDER_RETURN_STATUSES = [
	'OPEN',
	'REQUESTED',
	'APPROVED',
	'PARTIALLY_RECEIVED',
	'RECEIVED',
	'CLOSED',
	'REJECTED',
	'CANCELED'
] as const;
export type OrderReturnStatus = (typeof ORDER_RETURN_STATUSES)[number];

/** The states of a claim and of an exchange. */
export const RESOLUTION_STATUSES = ['OPEN', 'REQUESTED', 'APPROVED', 'CLOSED', 'REJECTED', 'CANCELED'] as const;
export type ResolutionStatus = (typeof RESOLUTION_STATUSES)[number];

export type OrderClaimType = 'REFUND' | 'REPLACE';
export type OrderClaimReason = 'MISSING_ITEM' | 'WRONG_ITEM' | 'PRODUCTION_FAILURE' | 'DAMAGED' | 'OTHER';

export interface IReturnReason {
	id: ID;
	code: string;
	label: string;
	description?: string | null;
	parentId?: ID | null;
	isActive?: boolean;
}

export interface IOrderReturnLine {
	id: ID;
	orderLineId?: ID | null;
	quantity: DecimalText;
	receivedQuantity: DecimalText;
	damagedQuantity: DecimalText;
	/** What is planned for the goods, or what was done with the last ones that arrived. */
	restock: boolean;
	reasonId?: ID | null;
	warehouseId?: ID | null;
	note?: string | null;
}

export interface IOrderReturn {
	id: ID;
	/** The version a change has to name: the API refuses it when somebody changed the return meanwhile. */
	version: number;
	number: string;
	status: OrderReturnStatus;
	orderId?: ID | null;
	currency: string;
	/** The refund expected when the return was asked for; each refund made is added to it. */
	refundAmount?: DecimalText | null;
	/** What the customer wrote, or why the return was rejected or canceled. */
	reason?: string | null;
	reasonId?: ID | null;
	note?: string | null;
	warehouseId?: ID | null;
	warehouse?: Pick<IWarehouse, 'id' | 'name'> | null;
	shippingOptionId?: ID | null;
	claimId?: ID | null;
	exchangeId?: ID | null;
	createdAt?: string;
	requestedAt?: string | null;
	approvedAt?: string | null;
	receivedAt?: string | null;
	canceledAt?: string | null;
	closedAt?: string | null;
	lines?: IOrderReturnLine[];
}

/** One line of a delivery that came back. What arrived damaged is counted apart from what arrived sound. */
export interface IReceiptLine {
	lineId: ID;
	receivedQuantity: number;
	damagedQuantity: number;
	/** Whether the sound goods go back to stock; the others are written off. */
	restock?: boolean;
}

export interface IReceiveReturnBody {
	lines: IReceiptLine[];
	warehouseId?: ID;
	note?: string;
}

export interface IReturnReceipt {
	returnId: ID;
	status: OrderReturnStatus;
	version: number;
	receivedQuantity: DecimalText;
	outstandingQuantity: DecimalText;
}

export interface IRefundReturnBody {
	amount: DecimalText;
	note?: string;
}

export interface IShipReturnBody {
	shippingOptionId?: ID;
	warehouseId?: ID;
	trackingNumber?: string;
}

/** The shipment that brings the goods back. */
export interface IReturnShipment {
	fulfillmentId: ID;
	trackingNumber?: string | null;
	labelUrl?: string | null;
}

export interface IOrderClaimLine {
	id: ID;
	orderLineId?: ID | null;
	variantId?: ID | null;
	quantity: DecimalText;
	reason: OrderClaimReason;
	/** Goods sent to the customer, and not the ones the claim is about. */
	isAdditionalItem: boolean;
	note?: string | null;
}

export interface IOrderClaim {
	id: ID;
	number: string;
	type: OrderClaimType;
	status: ResolutionStatus;
	orderId?: ID | null;
	currency: string;
	refundAmount?: DecimalText | null;
	reason?: string | null;
	note?: string | null;
	returnId?: ID | null;
	return?: Pick<IOrderReturn, 'id' | 'number' | 'status'> | null;
	metadata?: Record<string, unknown> | null;
	createdAt?: string;
	canceledAt?: string | null;
	lines?: IOrderClaimLine[];
}

export interface IOrderExchangeLine {
	id: ID;
	orderLineId?: ID | null;
	variantId?: ID | null;
	quantity: DecimalText;
	unitPrice: DecimalText;
	note?: string | null;
}

export interface IOrderExchange {
	id: ID;
	number: string;
	status: ResolutionStatus;
	orderId?: ID | null;
	currency: string;
	/** What the customer still pays (above zero) or gets back (below), known once the exchange is approved. */
	differenceDue?: DecimalText | null;
	allowBackorder: boolean;
	note?: string | null;
	returnId?: ID | null;
	return?: Pick<IOrderReturn, 'id' | 'number' | 'status'> | null;
	createdAt?: string;
	canceledAt?: string | null;
	lines?: IOrderExchangeLine[];
}

/** What the desk shows of the order a request belongs to. */
export interface IOrderBrief {
	id: ID;
	number: string;
	/** The name on the order's address, else its company, email or phone. */
	customer: string | null;
	/** What was sold, by the order's line and by the product variant. */
	items: ReadonlyMap<ID, IOrderItem>;
}

export interface IOrderItem {
	title: string;
	sku?: string | null;
}

/** A page of a list: which rows, and of which state. */
export interface ICaseListQuery {
	status?: string;
	skip: number;
	take: number;
}

export interface INamedOption {
	id: ID;
	name: string;
}
