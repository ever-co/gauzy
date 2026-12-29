import {
	DecimalString,
	IBasePerTenantAndOrganizationEntityModel,
	ID,
	IOrganizationVendor,
	IWarehouse
} from '@gauzy/contracts';

/**
 * The purchasing records as the API's REST routes answer them. Quantities, rates and amounts are exact decimal
 * strings: they are never turned into a JavaScript number on their way through these screens.
 */

export type PurchaseOrderStatus =
	'DRAFT' | 'SENT' | 'ACKNOWLEDGED' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELED' | 'CLOSED';

export const PURCHASE_ORDER_STATUSES: PurchaseOrderStatus[] = [
	'DRAFT',
	'SENT',
	'ACKNOWLEDGED',
	'PARTIALLY_RECEIVED',
	'RECEIVED',
	'CLOSED',
	'CANCELED'
];

export type GoodsReceiptStatus = 'POSTED' | 'CANCELED';

export const GOODS_RECEIPT_STATUSES: GoodsReceiptStatus[] = ['POSTED', 'CANCELED'];

export type VendorTermStatus = 'DRAFT' | 'ACTIVE' | 'INACTIVE';

export const VENDOR_TERM_STATUSES: VendorTermStatus[] = ['DRAFT', 'ACTIVE', 'INACTIVE'];

/** Where the price of an order line came from, as the API noted it when the line was written. */
export interface PurchaseOrderLinePricing {
	source?: 'TERM' | 'VARIANT_COST_PRICE' | 'MANUAL';
	/** Whether a person stated the discount; false when the API worked it out. Older lines do not tell. */
	discountStated?: boolean;
	leadTimeDays?: number;
	warnings?: string[];
}

export interface PurchaseOrderLine extends IBasePerTenantAndOrganizationEntityModel {
	purchaseOrderId?: ID;
	variantId?: ID;
	quantity: DecimalString;
	unitId?: ID | null;
	conversionFactor?: DecimalString;
	receivedQuantity: DecimalString;
	damagedQuantity: DecimalString;
	billedQuantity: DecimalString;
	unitCost: DecimalString;
	vendorTermId?: ID | null;
	taxRate?: DecimalString | null;
	discountTotal: DecimalString;
	total: DecimalString;
	expectedAt?: string | null;
	note?: string | null;
	metadata?: { pricing?: PurchaseOrderLinePricing } & Record<string, unknown>;
}

export interface PurchaseOrder extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	vendorId?: ID;
	vendor?: IOrganizationVendor | null;
	warehouseId?: ID;
	warehouse?: IWarehouse | null;
	vendorReference?: string | null;
	status: PurchaseOrderStatus;
	currency: string;
	subtotal: DecimalString;
	discountTotal: DecimalString;
	taxTotal: DecimalString;
	shippingTotal: DecimalString;
	grandTotal: DecimalString;
	paymentTermsDaysSnapshot?: number | null;
	dueDate?: string | null;
	expectedAt?: string | null;
	orderedAt?: string | null;
	sentAt?: string | null;
	acknowledgedAt?: string | null;
	approvedAt?: string | null;
	canceledAt?: string | null;
	closedAt?: string | null;
	version: number;
	note?: string | null;
	lines?: PurchaseOrderLine[];
}

/** One line of the body of `POST /purchase-orders` and `PUT /purchase-orders/:id`. */
export interface PurchaseOrderLineInput {
	variantId: ID;
	quantity: DecimalString;
	unitId?: ID;
	conversionFactor?: DecimalString;
	/** Left out: the API prices the line from the vendor's terms, then from the variant's cost price. */
	unitCost?: DecimalString;
	taxRate?: DecimalString;
	discountTotal?: DecimalString;
	note?: string;
}

/** What may still change on a draft order. */
export interface PurchaseOrderEditInput {
	vendorReference?: string;
	paymentTermsDaysSnapshot?: number;
	shippingTotal?: DecimalString;
	note?: string;
	/** Replaces every line of the order. */
	lines?: PurchaseOrderLineInput[];
}

export interface PurchaseOrderCreateInput extends PurchaseOrderEditInput {
	organizationId: ID;
	tenantId?: ID;
	vendorId: ID;
	warehouseId: ID;
	currency: string;
	expectedAt?: string;
	lines: PurchaseOrderLineInput[];
}

export interface ReceiptLineInput {
	purchaseOrderLineId: ID;
	quantity: DecimalString;
	damagedQuantity?: DecimalString;
	batchNumber?: string;
	expiresAt?: string;
}

export interface ReceivePurchaseOrderInput {
	organizationId: ID;
	tenantId?: ID;
	note?: string;
	lines: ReceiptLineInput[];
}

export interface GoodsReceiptLine extends IBasePerTenantAndOrganizationEntityModel {
	purchaseOrderLineId?: ID;
	variantId?: ID;
	quantity: DecimalString;
	damagedQuantity: DecimalString;
	unitCost: DecimalString;
	batchNumber?: string | null;
	expiresAt?: string | null;
	note?: string | null;
}

export interface GoodsReceipt extends IBasePerTenantAndOrganizationEntityModel {
	number: string;
	status: GoodsReceiptStatus;
	purchaseOrderId?: ID | null;
	purchaseOrder?: Pick<PurchaseOrder, 'id' | 'number'> | null;
	warehouseId?: ID | null;
	warehouse?: IWarehouse | null;
	receivedAt: string;
	canceledAt?: string | null;
	version: number;
	note?: string | null;
	lines?: GoodsReceiptLine[];
}

export interface VendorProductTerm extends IBasePerTenantAndOrganizationEntityModel {
	vendorId?: ID;
	vendor?: IOrganizationVendor | null;
	variantId?: ID;
	currency: string;
	unitCost: DecimalString;
	discountPercent?: DecimalString | null;
	minQuantity: DecimalString;
	packSize?: DecimalString | null;
	packLabel?: string | null;
	leadTimeDays?: number | null;
	vendorProductCode?: string | null;
	vendorProductName?: string | null;
	overReceiptTolerancePercent?: DecimalString | null;
	priority: number;
	startsAt?: string | null;
	endsAt?: string | null;
	status: VendorTermStatus;
}

export interface VendorProductTermInput {
	organizationId?: ID;
	tenantId?: ID;
	vendorId?: ID;
	variantId?: ID;
	currency?: string;
	/** The price of one base unit; a new term may state the price of the pack instead. */
	unitCost?: DecimalString;
	packPrice?: DecimalString;
	discountPercent?: DecimalString | null;
	minQuantity?: DecimalString;
	packSize?: DecimalString | null;
	packLabel?: string | null;
	leadTimeDays?: number | null;
	vendorProductCode?: string | null;
	vendorProductName?: string | null;
	overReceiptTolerancePercent?: DecimalString | null;
	priority?: number;
	status?: VendorTermStatus;
}

/** `GET /purchase-orders/:id/flow`: the order's lines against the receipts and the bills written for them. */
export interface PurchaseOrderFlow {
	purchaseOrder: { purchaseOrderId: ID; number: string; status: PurchaseOrderStatus; version: number };
	lines: PurchaseOrderFlowLine[];
	receipts: PurchaseOrderFlowReceipt[];
	bills: PurchaseOrderFlowBill[];
	/** Bills the caller may not read, counted only. */
	hiddenBillCount: number;
}

export interface PurchaseOrderFlowLine {
	purchaseOrderLineId: ID;
	variantId: ID;
	quantity: DecimalString;
	receivedQuantity: DecimalString;
	damagedQuantity: DecimalString;
	billedQuantity: DecimalString;
	openQuantity: DecimalString;
}

export interface PurchaseOrderFlowReceipt {
	goodsReceiptId: ID;
	number: string;
	status: GoodsReceiptStatus;
	receivedAt: string;
	lines: { purchaseOrderLineId: ID; quantity: DecimalString; damagedQuantity: DecimalString }[];
}

export interface PurchaseOrderFlowBill {
	invoiceId: ID;
	invoiceNumber?: number;
	status?: string;
	invoiceDate?: string;
	currency?: string;
	lines: { purchaseOrderLineId: ID; quantity: DecimalString }[];
}

/** A row of a picker: a vendor, a warehouse, a currency or a product variant. */
export interface PurchasingChoice {
	value: string;
	label: string;
	/** The currency the vendor is usually paid in. */
	currency?: string;
}
