import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool, registerWriteTool, WriteCommitContext, WritePreview } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import { McpToolRoute } from './tool-metadata';
import { buildListQuery, pageAnswerOf, validateOrganizationContext } from './utils';

const PURCHASE_ORDERS_PATH = '/api/purchase-orders';
const GOODS_RECEIPTS_PATH = '/api/goods-receipts';
const VENDOR_TERMS_PATH = '/api/vendor-product-terms';

/** What every purchasing tool declares: its group and the feature code its routes are gated by. */
const PURCHASING = { group: 'purchasing', feature: 'FEATURE_PURCHASING' };

const PURCHASE_ORDER: McpToolRoute = { method: 'GET', path: '/api/purchase-orders/:id' };
const PURCHASE_ORDER_FLOW: McpToolRoute = { method: 'GET', path: '/api/purchase-orders/:id/flow' };
const PURCHASE_ORDER_LIST: McpToolRoute = { method: 'GET', path: '/api/purchase-orders' };
const SEND_PURCHASE_ORDER: McpToolRoute = { method: 'POST', path: '/api/purchase-orders/:id/send' };
const CREATE_GOODS_RECEIPT: McpToolRoute = { method: 'POST', path: '/api/goods-receipts' };
const VENDOR_TERM: McpToolRoute = { method: 'GET', path: '/api/vendor-product-terms/:id' };
const VENDOR_TERM_LIST: McpToolRoute = { method: 'GET', path: '/api/vendor-product-terms' };

const DEFAULT_PAGE_SIZE = 20;

/** The fractional digits of the purchasing quantity and amount columns, `numeric(20,6)`. */
const DECIMAL_SCALE = 6;

/** A decimal such a column holds exactly: up to 14 whole digits and 6 decimals, without a sign or an exponent. */
const EXACT_DECIMAL = /^\d{1,14}(?:\.\d{1,6})?$/;

/** The statuses goods are received in: the order was sent and is not received in full. */
const RECEIVABLE_STATUSES: ReadonlySet<string> = new Set(['SENT', 'ACKNOWLEDGED', 'PARTIALLY_RECEIVED']);

/** The receipt route refuses an `Idempotency-Key` shorter than this. */
const SHORTEST_RECEIPT_KEY = 8;

interface PurchaseOrderStatusArgs extends ToolArgs {
	purchaseOrderId?: string;
	number?: string;
}

interface VendorTermListArgs extends ToolArgs {
	vendorId?: string;
	variantId?: string;
	status?: string;
	currency?: string;
	vendorProductCode?: string;
	page?: number;
	limit?: number;
}

interface ListPage {
	items?: unknown[];
	total?: number;
}

interface SendPurchaseOrderArgs extends ToolArgs {
	purchaseOrderId: string;
	email?: string;
	note?: string;
}

interface ReceiptLineArgs {
	purchaseOrderLineId: string;
	quantity: string;
	damagedQuantity?: string;
	unitCost?: string;
	batchNumber?: string;
	expiresAt?: string;
	warehouseBinId?: string;
	note?: string;
}

interface RecordReceiptArgs extends ToolArgs {
	purchaseOrderId: string;
	lines: ReceiptLineArgs[];
	warehouseId?: string;
	receivedAt?: string;
	overReceiptTolerance?: string;
	note?: string;
}

/** What the send preview reads of a purchase order. */
interface PurchaseOrderRow {
	id: string;
	number: string;
	status: string;
	version: number;
	approvedAt?: string | null;
	vendorId?: string;
	vendor?: { name?: string } | null;
	currency?: string;
	grandTotal?: string;
	note?: string | null;
	lines?: unknown[];
}

interface OrderFlowLine {
	purchaseOrderLineId: string;
	variantId: string;
	quantity: string;
	receivedQuantity: string;
	damagedQuantity: string;
	openQuantity: string;
}

/** What the receipt preview reads of a purchase order's document flow. */
interface OrderFlow {
	purchaseOrder: { purchaseOrderId: string; number: string; status: string; warehouseId?: string; version: number };
	lines: OrderFlowLine[];
}

/** What a delivery brings to one order line, in millionths: its entries for that line summed. */
interface Arriving {
	good: bigint;
	damaged: bigint;
	/** The entries of the line with no quantity at all: the route refuses each one, whatever the others bring. */
	emptyEntries: number;
}

/** The order a call names: its id, else the order of the caller's organization with that number. */
async function purchaseOrderIdOf({ purchaseOrderId, number }: PurchaseOrderStatusArgs): Promise<string> {
	if (purchaseOrderId) {
		return purchaseOrderId;
	}
	if (!number) {
		throw new Error('Name the purchase order: its purchaseOrderId or its number.');
	}
	const scope = validateOrganizationContext();
	const params = buildListQuery(scope, { number }, { limit: 1 });
	const page = await apiClient.get<ListPage>(PURCHASE_ORDERS_PATH, { params });
	const [order] = (page?.items ?? []) as Array<{ id: string }>;
	if (!order) {
		throw new Error(`No purchase order numbered ${number} in this organization.`);
	}
	return order.id;
}

/** The order with its lines, receipts and supplier, and its document flow. */
async function readPurchaseOrderStatus(args: PurchaseOrderStatusArgs) {
	const id = await purchaseOrderIdOf(args);
	const order = await apiClient.get(`${PURCHASE_ORDERS_PATH}/${id}`);
	const flow = await apiClient.get(`${PURCHASE_ORDERS_PATH}/${id}/flow`);
	return { order, flow };
}

async function listVendorTerms(args: VendorTermListArgs) {
	const { page = 1, limit = DEFAULT_PAGE_SIZE, vendorId, variantId, status, currency, vendorProductCode } = args;
	const scope = validateOrganizationContext();
	const where = { vendorId, variantId, status, currency, vendorProductCode };
	const params = buildListQuery(scope, where, { page, limit });
	const answer = await apiClient.get<ListPage>(VENDOR_TERMS_PATH, { params });
	return pageAnswerOf(answer, page, limit);
}

/** An input the purchasing routes take as an exact decimal string. */
function exactDecimal(description: string) {
	return z.string().regex(EXACT_DECIMAL, 'An exact decimal, for example "8" or "8.5"').describe(description);
}

/** A decimal string in whole millionths, the scale the purchasing columns store. */
function unitsOf(value: string | undefined): bigint {
	const text = String(value ?? '0');
	const [whole, fraction = ''] = text.split('.');
	const padded = fraction.padEnd(DECIMAL_SCALE, '0');
	const millionths = padded.slice(0, DECIMAL_SCALE);
	return BigInt(`${whole}${millionths}`);
}

/** Whole millionths as a decimal string at the columns' scale: `-2000000n` is `-2.000000`. */
function decimalOf(units: bigint): string {
	let sign = '';
	let magnitude = units;
	if (units < 0n) {
		sign = '-';
		magnitude = -units;
	}
	const digits = magnitude.toString().padStart(DECIMAL_SCALE + 1, '0');
	const cut = digits.length - DECIMAL_SCALE;
	return `${sign}${digits.slice(0, cut)}.${digits.slice(cut)}`;
}

function sendEffectsOf(order: PurchaseOrderRow, args: SendPurchaseOrderArgs) {
	return {
		purchaseOrder: {
			id: order.id,
			number: order.number,
			version: order.version,
			vendorId: order.vendorId ?? null,
			supplier: order.vendor?.name ?? null,
			currency: order.currency ?? null,
			grandTotal: order.grandTotal ?? null,
			lineCount: order.lines?.length ?? 0
		},
		status: { from: order.status, to: 'SENT' },
		sentTo: args.email ?? null,
		note: args.note ?? order.note ?? null
	};
}

/** The refusals of the send route the preview can see on the order. */
function sendWarningsOf(order: PurchaseOrderRow): string[] {
	const warnings: string[] = [];
	if (order.status !== 'DRAFT') {
		warnings.push(
			`Purchase order ${order.number} is ${order.status}: only a draft is sent, so the route will refuse it.`
		);
	}
	if (!order.approvedAt) {
		warnings.push(`Purchase order ${order.number} is not approved: the route will refuse to send it until it is.`);
	}
	return warnings;
}

async function previewSendPurchaseOrder(args: SendPurchaseOrderArgs): Promise<WritePreview> {
	const order = await apiClient.get<PurchaseOrderRow>(`${PURCHASE_ORDERS_PATH}/${args.purchaseOrderId}`);
	const effects = sendEffectsOf(order, args);
	const warnings = sendWarningsOf(order);
	return { effects, warnings };
}

function sendPurchaseOrder(args: SendPurchaseOrderArgs) {
	const body = { email: args.email, note: args.note };
	return apiClient.post(`${PURCHASE_ORDERS_PATH}/${args.purchaseOrderId}/send`, body);
}

/** What the delivery brings to each order line it names, in the order they are named. */
function arrivingByLine(lines: readonly ReceiptLineArgs[]): Map<string, Arriving> {
	const arriving = new Map<string, Arriving>();
	for (const line of lines) {
		const known = arriving.get(line.purchaseOrderLineId) ?? { good: 0n, damaged: 0n, emptyEntries: 0 };
		const entryGood = unitsOf(line.quantity);
		const entryDamaged = unitsOf(line.damagedQuantity);
		let emptyEntries = known.emptyEntries;
		if (entryGood + entryDamaged <= 0n) {
			emptyEntries += 1;
		}
		const good = known.good + entryGood;
		const damaged = known.damaged + entryDamaged;
		arriving.set(line.purchaseOrderLineId, { good, damaged, emptyEntries });
	}
	return arriving;
}

function orderLinesOf(flow: OrderFlow): Map<string, OrderFlowLine> {
	const lines = flow.lines ?? [];
	return new Map(lines.map((line) => [line.purchaseOrderLineId, line]));
}

/** A quantity, or zero below zero. */
function atLeastZero(units: bigint): bigint {
	if (units < 0n) {
		return 0n;
	}
	return units;
}

/**
 * What a receipt does to one order line. The open quantity stops at zero, as the order reads it after the receipt;
 * what arrives past it is shown apart, as the quantity taken from the line's over-receipt allowance.
 */
function receiptLineEffectOf(orderLine: OrderFlowLine, arriving: Arriving) {
	const remaining = unitsOf(orderLine.openQuantity) - arriving.good - arriving.damaged;
	const openAfter = atLeastZero(remaining);
	const overReceipt = atLeastZero(-remaining);
	return {
		purchaseOrderLineId: orderLine.purchaseOrderLineId,
		variantId: orderLine.variantId,
		ordered: orderLine.quantity,
		received: orderLine.receivedQuantity,
		damaged: orderLine.damagedQuantity,
		open: orderLine.openQuantity,
		arriving: decimalOf(arriving.good),
		arrivingDamaged: decimalOf(arriving.damaged),
		openAfter: decimalOf(openAfter),
		overReceipt: decimalOf(overReceipt)
	};
}

function receiptEffectsOf(flow: OrderFlow, args: RecordReceiptArgs, arriving: Map<string, Arriving>) {
	const { purchaseOrderId, number, status, version, warehouseId } = flow.purchaseOrder;
	const orderLines = orderLinesOf(flow);
	const lines: Array<ReturnType<typeof receiptLineEffectOf>> = [];
	for (const [id, brought] of arriving) {
		const orderLine = orderLines.get(id);
		if (orderLine) {
			lines.push(receiptLineEffectOf(orderLine, brought));
		}
	}
	return {
		purchaseOrder: { id: purchaseOrderId, number, status, version },
		warehouseId: args.warehouseId ?? warehouseId ?? null,
		receivedAt: args.receivedAt ?? null,
		lines
	};
}

/** Why the receipt route would refuse a line, or needs the line's over-receipt allowance for it. */
function receiptLineWarningsOf(id: string, brought: Arriving, orderLine: OrderFlowLine | undefined, order: string) {
	if (!orderLine) {
		return [`Line ${id} is not a line of purchase order ${order}: the route will refuse this receipt.`];
	}
	if (brought.emptyEntries > 0) {
		return [`An entry of line ${id} receives no quantity: the route will refuse this receipt.`];
	}
	const total = brought.good + brought.damaged;
	const open = unitsOf(orderLine.openQuantity);
	if (total > open) {
		return [
			`Line ${id}: ${decimalOf(total)} arriving against ${orderLine.openQuantity} open: the route accepts the ` +
				'excess only within the over-receipt allowance in force for the line.'
		];
	}
	return [];
}

/** The route refuses goods received at another location than the order's: that would be a transfer. */
function locationWarningsOf(flow: OrderFlow, args: RecordReceiptArgs): string[] {
	const { number, warehouseId } = flow.purchaseOrder;
	const bothNamed = !!args.warehouseId && !!warehouseId;
	if (!bothNamed) {
		return [];
	}
	if (args.warehouseId === warehouseId) {
		return [];
	}
	return [
		`Purchase order ${number} receives at ${warehouseId}: the route will refuse goods received at ${args.warehouseId}.`
	];
}

function receiptWarningsOf(flow: OrderFlow, args: RecordReceiptArgs, arriving: Map<string, Arriving>): string[] {
	const { number, status } = flow.purchaseOrder;
	const warnings: string[] = [];
	if (!RECEIVABLE_STATUSES.has(status)) {
		warnings.push(
			`Purchase order ${number} is ${status}: goods are received only against an order that was sent and is ` +
				'not received in full, so the route will refuse this receipt.'
		);
	}
	warnings.push(...locationWarningsOf(flow, args));
	const orderLines = orderLinesOf(flow);
	for (const [id, brought] of arriving) {
		warnings.push(...receiptLineWarningsOf(id, brought, orderLines.get(id), number));
	}
	return warnings;
}

async function previewRecordReceipt(args: RecordReceiptArgs): Promise<WritePreview> {
	const flow = await apiClient.get<OrderFlow>(`${PURCHASE_ORDERS_PATH}/${args.purchaseOrderId}/flow`);
	const arriving = arrivingByLine(args.lines);
	const effects = receiptEffectsOf(flow, args, arriving);
	const warnings = receiptWarningsOf(flow, args, arriving);
	return { effects, warnings };
}

/** The body of `POST /goods-receipts`: the fields of its DTO the call states. */
function receiptBodyOf(args: RecordReceiptArgs) {
	const { purchaseOrderId, warehouseId, receivedAt, overReceiptTolerance, note, lines } = args;
	return { purchaseOrderId, warehouseId, receivedAt, overReceiptTolerance, note, lines };
}

function recordReceipt(args: RecordReceiptArgs, { idempotencyKey }: WriteCommitContext) {
	if (idempotencyKey.length < SHORTEST_RECEIPT_KEY) {
		throw new Error(
			`The receipt route takes an idempotencyKey of at least ${SHORTEST_RECEIPT_KEY} characters. Nothing was written.`
		);
	}
	const body = receiptBodyOf(args);
	const headers = { 'Idempotency-Key': idempotencyKey };
	return apiClient.post(GOODS_RECEIPTS_PATH, body, { headers });
}

function registerPurchaseOrderStatusTool(server: McpServer): void {
	registerReadTool<PurchaseOrderStatusArgs>(server, {
		name: 'purchasing_order_status',
		description:
			'The status of a purchase order, named by its id or its number: the order with its lines, receipts, ' +
			'supplier and dates, and its document flow (per line what was ordered, received, damaged, billed and is ' +
			'still open; the receipts and the bills downstream). Reads GET /purchase-orders/:id and ' +
			'GET /purchase-orders/:id/flow under PURCHASE_ORDERS_VIEW, where FEATURE_PURCHASING is on.',
		schema: {
			purchaseOrderId: z
				.string()
				.uuid()
				.optional()
				.describe('The purchase order, for example 6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f'),
			number: z.string().min(1).max(64).optional().describe('Or its number, for example PO-0042')
		},
		metadata: {
			...PURCHASING,
			permissions: ['PURCHASE_ORDERS_VIEW'],
			route: PURCHASE_ORDER,
			reads: [PURCHASE_ORDER_FLOW, PURCHASE_ORDER_LIST]
		},
		read: (args) => explained('Could not read the purchase order', () => readPurchaseOrderStatus(args))
	});
}

function registerVendorTermListTool(server: McpServer): void {
	registerReadTool<VendorTermListArgs>(server, {
		name: 'purchasing_list_vendor_terms',
		description:
			"The negotiated terms with the organization's suppliers (price per base unit, discount, quantity break, " +
			'pack, lead time, over-receipt allowance, validity), filtered by supplier, variant, status, currency or ' +
			'supplier product code, a page at a time. Reads GET /vendor-product-terms under VENDOR_TERMS_VIEW, where ' +
			'FEATURE_PURCHASING is on.',
		schema: {
			vendorId: z.string().uuid().optional().describe('One supplier (organization vendor)'),
			variantId: z.string().uuid().optional().describe('One product variant'),
			status: z.enum(['DRAFT', 'ACTIVE', 'INACTIVE']).optional().describe('One status, for example ACTIVE'),
			currency: z.string().length(3).optional().describe('One currency, ISO 4217, for example EUR'),
			vendorProductCode: z.string().max(64).optional().describe("The supplier's own product code"),
			page: z.number().int().min(1).optional().describe('The page, from 1 (default 1)'),
			limit: z.number().int().min(1).max(100).optional().describe('Terms per page (default 20, at most 100)')
		},
		metadata: { ...PURCHASING, permissions: ['VENDOR_TERMS_VIEW'], route: VENDOR_TERM_LIST },
		read: (args) => explained('Could not list the vendor terms', () => listVendorTerms(args))
	});
}

function registerVendorTermTool(server: McpServer): void {
	registerReadTool<{ id: string }>(server, {
		name: 'purchasing_get_vendor_term',
		description:
			'One negotiated term with a supplier, by id. Reads GET /vendor-product-terms/:id under VENDOR_TERMS_VIEW, ' +
			'where FEATURE_PURCHASING is on.',
		schema: {
			id: z.string().uuid().describe('The term, for example the id purchasing_list_vendor_terms answers')
		},
		metadata: { ...PURCHASING, permissions: ['VENDOR_TERMS_VIEW'], route: VENDOR_TERM },
		read: ({ id }) => explained('Could not read the vendor term', () => apiClient.get(`${VENDOR_TERMS_PATH}/${id}`))
	});
}

function registerSendPurchaseOrderTool(server: McpServer): void {
	registerWriteTool<SendPurchaseOrderArgs>(server, {
		name: 'purchasing_send_order',
		description:
			'Records an approved draft purchase order as sent to the supplier: the order moves to SENT, each line is ' +
			'dated from its lead time, an order with payment terms in days gets its due date, and the ordered ' +
			'quantities count as incoming at the receiving location. The preview reads the order and warns when the ' +
			'route would refuse it (not a draft, not approved). Calls POST /purchase-orders/:id/send under ' +
			'PURCHASE_ORDERS_SEND, its preview GET /purchase-orders/:id under PURCHASE_ORDERS_VIEW, where ' +
			'FEATURE_PURCHASING is on.',
		schema: {
			purchaseOrderId: z
				.string()
				.uuid()
				.describe('The purchase order, for example the id purchasing_order_status answers'),
			email: z
				.string()
				.min(1)
				.optional()
				.describe(
					"The recipient recorded on the order when it is not the supplier's own, for example orders@acme.example"
				),
			note: z.string().optional().describe('A note that replaces the note of the order')
		},
		metadata: {
			...PURCHASING,
			permissions: ['PURCHASE_ORDERS_SEND', 'PURCHASE_ORDERS_VIEW'],
			route: SEND_PURCHASE_ORDER,
			reads: [PURCHASE_ORDER],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.destructive,
		preview: (args) =>
			explained('Could not preview sending the purchase order', () => previewSendPurchaseOrder(args)),
		commit: (args) => explained('Could not send the purchase order', () => sendPurchaseOrder(args))
	});
}

/** The inputs of one received line: the fields of the receipt route's line DTO. */
const RECEIPT_LINE = {
	purchaseOrderLineId: z
		.string()
		.uuid()
		.describe('The order line, for example a purchaseOrderLineId of the flow purchasing_order_status answers'),
	quantity: exactDecimal('The good quantity, for example "8" or "8.5"'),
	damagedQuantity: exactDecimal('The quantity that arrived damaged, for example "1"').optional(),
	unitCost: exactDecimal("The landed cost of one unit; the order line's cost when omitted").optional(),
	batchNumber: z.string().max(64).optional().describe('The batch or lot, for example LOT-2026-11'),
	expiresAt: z
		.string()
		.datetime({ offset: true })
		.optional()
		.describe('When the units expire, for example 2027-05-31T00:00:00Z'),
	warehouseBinId: z.string().uuid().optional().describe('The bin the units were put in'),
	note: z.string().optional().describe('A note kept on the receipt line')
};

function registerRecordReceiptTool(server: McpServer): void {
	registerWriteTool<RecordReceiptArgs>(server, {
		name: 'purchasing_record_receipt',
		description:
			'Records goods that arrived against a purchase order: a posted receipt whose good quantities are booked ' +
			'into stock at the location and whose damaged quantities are recorded without becoming sellable, and the ' +
			"order's received quantities and status moved. The preview reads the order's document flow and shows per " +
			'order line what is ordered, received and open, what arrives and what stays open, with a warning where the ' +
			'route would refuse the receipt or needs the over-receipt allowance. Calls POST /goods-receipts under ' +
			'GOODS_RECEIPTS_CREATE with the idempotencyKey (at least 8 characters) as its Idempotency-Key, its preview ' +
			'GET /purchase-orders/:id/flow under PURCHASE_ORDERS_VIEW, where FEATURE_PURCHASING is on.',
		schema: {
			purchaseOrderId: z.string().uuid().describe('The purchase order the goods arrived against'),
			lines: z
				.array(z.object(RECEIPT_LINE))
				.min(1)
				.describe('What arrived: one entry per order line, or per batch or bin of a line'),
			warehouseId: z
				.string()
				.uuid()
				.optional()
				.describe("Where the goods arrived; the order's own location when omitted"),
			receivedAt: z
				.string()
				.datetime({ offset: true })
				.optional()
				.describe('When they arrived, for example 2026-11-29T09:00:00Z; now when omitted'),
			overReceiptTolerance: exactDecimal(
				'The fraction a line may be exceeded by, for example "0.05" for five percent; the line\'s term, ' +
					"then the organization's setting, when omitted"
			).optional(),
			note: z.string().optional().describe('A note kept on the receipt')
		},
		metadata: {
			...PURCHASING,
			permissions: ['GOODS_RECEIPTS_CREATE', 'PURCHASE_ORDERS_VIEW'],
			route: CREATE_GOODS_RECEIPT,
			reads: [PURCHASE_ORDER_FLOW],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.write,
		preview: (args) => explained('Could not preview the receipt', () => previewRecordReceipt(args)),
		commit: (args, context) => explained('Could not record the receipt', () => recordReceipt(args, context))
	});
}

/**
 * The purchasing tools, over the purchasing routes: each call runs as the signed-in user, under the route's own
 * permission and feature code. The writing tools answer a preview unless called with `preview: false`.
 */
export function registerPurchasingTools(server: McpServer): void {
	registerPurchaseOrderStatusTool(server);
	registerVendorTermListTool(server);
	registerVendorTermTool(server);
	registerSendPurchaseOrderTool(server);
	registerRecordReceiptTool(server);
}
