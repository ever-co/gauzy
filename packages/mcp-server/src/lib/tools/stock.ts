import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { McpToolRoute } from './tool-metadata';
import { pageAnswerOf, pageOf, readAllPages, validateOrganizationContext } from './utils';

const LEVELS_PATH = '/api/stock-levels';
const MOVEMENTS_PATH = '/api/stock-movements';
const TRANSFERS_PATH = '/api/stock-transfers';
const TRANSFER_LINES_PATH = '/api/stock-transfer-lines';
const ADJUSTMENTS_PATH = '/api/stock-adjustments';
const RESERVATIONS_PATH = '/api/stock-reservations';
const ALERTS_PATH = '/api/stock-alerts';
const COUNTS_PATH = '/api/stock-counts';

/** What every stock tool declares: its group and the feature code its routes are gated by. */
const STOCK = { group: 'stock', feature: 'FEATURE_INVENTORY' };

const LEVEL_LIST: McpToolRoute = { method: 'GET', path: '/api/stock-levels' };
const MOVEMENT_LIST: McpToolRoute = { method: 'GET', path: '/api/stock-movements' };
const TRANSFER_LIST: McpToolRoute = { method: 'GET', path: '/api/stock-transfers' };
const TRANSFER: McpToolRoute = { method: 'GET', path: '/api/stock-transfers/:id' };
const TRANSFER_LINE_LIST: McpToolRoute = { method: 'GET', path: '/api/stock-transfer-lines' };
const ADJUSTMENT_LIST: McpToolRoute = { method: 'GET', path: '/api/stock-adjustments' };
const RESERVATION_LIST: McpToolRoute = { method: 'GET', path: '/api/stock-reservations' };
const ALERT_LIST: McpToolRoute = { method: 'GET', path: '/api/stock-alerts' };
const COUNT_LIST: McpToolRoute = { method: 'GET', path: '/api/stock-counts' };
const COUNT: McpToolRoute = { method: 'GET', path: '/api/stock-counts/:id' };
const COUNT_LINES: McpToolRoute = { method: 'GET', path: '/api/stock-counts/:id/lines' };

const DEFAULT_PAGE_SIZE = 20;

/** The largest page `GET /stock-levels` answers; the tools ask no other list for a larger one either. */
const LARGEST_PAGE = 100;

/**
 * The most movements one call answers. It is above the largest page of the other lists because the ledger route answers
 * its newest rows only and has no second page: an older movement is reached by asking for more rows.
 */
const MOST_MOVEMENTS = 500;

/** `StockTransferStatus` of the API. */
export const STOCK_TRANSFER_STATUSES = [
	'DRAFT',
	'REQUESTED',
	'APPROVED',
	'IN_TRANSIT',
	'PARTIALLY_RECEIVED',
	'RECEIVED',
	'CANCELED'
] as const;

/** `StockAdjustmentStatus` of the API. */
export const STOCK_ADJUSTMENT_STATUSES = ['DRAFT', 'APPLIED', 'CANCELED'] as const;

/** `StockAdjustmentType` of the API. */
export const STOCK_ADJUSTMENT_TYPES = ['INCREASE', 'DECREASE', 'SET', 'SCRAP', 'DAMAGE', 'FOUND'] as const;

/** `StockReservationStatus` of the API. */
export const STOCK_RESERVATION_STATUSES = ['ACTIVE', 'RELEASED', 'CONSUMED', 'EXPIRED'] as const;

/** `StockReservationReferenceType` of the API: the kinds of document that hold stock. */
export const STOCK_RESERVATION_REFERENCE_TYPES = [
	'CART',
	'ORDER',
	'RETURN',
	'CLAIM',
	'EXCHANGE',
	'TRANSFER',
	'SUBSCRIPTION'
] as const;

/** `StockCountStatus` of the API. */
export const STOCK_COUNT_STATUSES = ['DRAFT', 'OPEN', 'COUNTING', 'REVIEW', 'CLOSED', 'CANCELED'] as const;

/** `StockCountMode` of the API. */
export const STOCK_COUNT_MODES = ['FULL', 'CYCLE', 'SPOT', 'RECOUNT'] as const;

interface PageArgs extends ToolArgs {
	page?: number;
	limit?: number;
}

interface AvailabilityArgs extends PageArgs {
	warehouseId?: string;
	variantId?: string;
}

interface ItemLocationsArgs extends ToolArgs {
	variantId: string;
}

interface MovementListArgs extends ToolArgs {
	variantId: string;
	warehouseId: string;
	limit?: number;
}

interface TransferListArgs extends PageArgs {
	status?: string;
	fromWarehouseId?: string;
	toWarehouseId?: string;
	number?: string;
}

interface TransferArgs extends PageArgs {
	transferId: string;
}

interface AdjustmentListArgs extends PageArgs {
	status?: string;
	type?: string;
	warehouseId?: string;
	variantId?: string;
	reasonCode?: string;
	number?: string;
}

interface ReservationListArgs extends PageArgs {
	status?: string;
	warehouseId?: string;
	variantId?: string;
	referenceType?: string;
	referenceId?: string;
}

interface AlertListArgs extends PageArgs {
	warehouseId?: string;
	variantId?: string;
}

interface CountListArgs extends PageArgs {
	status?: string;
	mode?: string;
	warehouseId?: string;
	number?: string;
}

interface CountArgs extends PageArgs {
	countId: string;
}

interface ListPage<T = unknown> {
	items?: T[];
	total?: number;
}

/** What `find_item_locations` reads of a level: what one variant holds at one location. */
interface StockLevel {
	quantity: number;
	availableQuantity: number;
	isUnlimited?: boolean;
}

/** A physical count as its routes answer it, as far as the tools read it. */
interface StockCount {
	status?: string;
	blindCount?: boolean;
	varianceUnits?: number;
	varianceValue?: number;
}

/** The rows of a route that answers a list and no count beside it. */
function rowsOf<T>(answer: unknown): T[] {
	if (Array.isArray(answer)) {
		return answer;
	}
	return [];
}

/**
 * One page of a stock list route. Unlike the `BaseQueryDTO` lists, these routes read each filter as a query parameter
 * of its own rather than inside `where`, and `skip` as the number of the page rather than a count of rows.
 */
async function readPage<T>(path: string, filters: Record<string, unknown>, page: number, limit: number) {
	const params = { ...filters, take: limit, skip: page };
	const answer = await apiClient.get<ListPage<T>>(path, { params });
	return pageAnswerOf(answer, page, limit);
}

/** One page of a stock list route, of the organization the caller is signed in to. */
function readOrganizationPage<T>(
	path: string,
	filters: Record<string, unknown>,
	{ page = 1, limit = DEFAULT_PAGE_SIZE }: PageArgs
) {
	const { organizationId, tenantId } = validateOrganizationContext();
	return readPage<T>(path, { organizationId, tenantId, ...filters }, page, limit);
}

/** The page after this one, for a route that counts nothing: a full page may be followed by another. */
function pageAfterFull(rows: number, page: number, limit: number): number | null {
	if (rows < limit) {
		return null;
	}
	return page + 1;
}

async function readAvailability(args: AvailabilityArgs) {
	const { warehouseId, variantId, page = 1, limit = DEFAULT_PAGE_SIZE } = args;
	const params = { warehouseId, variantId, take: limit, skip: page };
	const items = rowsOf(await apiClient.get<unknown>(LEVELS_PATH, { params }));
	return { items, page, limit, nextPage: pageAfterFull(items.length, page, limit) };
}

/** Whether a location has units of the variant on hand, or sells it without counting them. */
function holdsUnits({ quantity, isUnlimited }: StockLevel): boolean {
	return quantity > 0 || isUnlimited === true;
}

function mostAvailableFirst(left: StockLevel, right: StockLevel): number {
	return right.availableQuantity - left.availableQuantity;
}

async function findItemLocations({ variantId }: ItemLocationsArgs) {
	const levels = await readAllPages<StockLevel>(LEVELS_PATH, (page, take) => ({ variantId, take, skip: page }));
	const locations = levels.filter(holdsUnits).sort(mostAvailableFirst);
	return { variantId, locations, locationsWithoutUnits: levels.length - locations.length };
}

async function listMovements({ variantId, warehouseId, limit = DEFAULT_PAGE_SIZE }: MovementListArgs) {
	const params = { variantId, warehouseId, take: limit };
	const answer = await apiClient.get<ListPage>(MOVEMENTS_PATH, { params });
	const items = answer?.items ?? [];
	const total = answer?.total ?? items.length;
	return { items, total, limit, olderNotShown: total - items.length };
}

function listTransfers(args: TransferListArgs) {
	const { status, fromWarehouseId, toWarehouseId, number } = args;
	return readOrganizationPage(TRANSFERS_PATH, { status, fromWarehouseId, toWarehouseId, number }, args);
}

/**
 * A transfer and one page of its lines. The lines are asked for by their transfer alone: it was just read under the
 * caller's own reach, and an administrator may read the transfer of an organization they are not signed in to.
 */
async function readTransfer({ transferId, page = 1, limit = LARGEST_PAGE }: TransferArgs) {
	const transfer = await apiClient.get(`${TRANSFERS_PATH}/${transferId}`);
	const lines = await readPage(TRANSFER_LINES_PATH, { transferId }, page, limit);
	return { transfer, lines };
}

function listAdjustments(args: AdjustmentListArgs) {
	const { status, type, warehouseId, variantId, reasonCode, number } = args;
	const filters = { status, type, warehouseId, variantId, reasonCode, number };
	return readOrganizationPage(ADJUSTMENTS_PATH, filters, args);
}

function listReservations(args: ReservationListArgs) {
	const { status, warehouseId, variantId, referenceType, referenceId } = args;
	const filters = { status, warehouseId, variantId, referenceType, referenceId };
	return readOrganizationPage(RESERVATIONS_PATH, filters, args);
}

function listAlerts(args: AlertListArgs) {
	const { warehouseId, variantId } = args;
	return readOrganizationPage(ALERTS_PATH, { warehouseId, variantId }, args);
}

/**
 * A count without the figures that would mislead. The API stores `varianceValue` and never computes it, so its 0 would
 * read as a count that lost nothing. The total variance of a blind count tells the person counting what the system
 * expects, as the line variances its lines route withholds would, so it is left out until the count has ended.
 */
function countAnswerOf(count: StockCount): StockCount {
	const answer = { ...count };
	delete answer.varianceValue;
	const hasEnded = count.status === 'CLOSED' || count.status === 'CANCELED';
	if (count.blindCount && !hasEnded) {
		delete answer.varianceUnits;
	}
	return answer;
}

async function listCounts(args: CountListArgs) {
	const { status, mode, warehouseId, number } = args;
	const counts = await readOrganizationPage<StockCount>(COUNTS_PATH, { status, mode, warehouseId, number }, args);
	return { ...counts, items: counts.items.map(countAnswerOf) };
}

function byId(left: { id: string }, right: { id: string }): number {
	if (left.id < right.id) {
		return -1;
	}
	return 1;
}

/**
 * A count and one page of its lines. They come from the count's own lines route, which leaves the expected quantity and
 * the variance out of a blind count. It answers every line, in no stated order, so the tool orders and pages them.
 */
async function readCount({ countId, page = 1, limit = LARGEST_PAGE }: CountArgs) {
	const count = await apiClient.get<StockCount>(`${COUNTS_PATH}/${countId}`);
	const answer = await apiClient.get<unknown>(`${COUNTS_PATH}/${countId}/lines`);
	const everyLine = rowsOf<{ id: string }>(answer).sort(byId);
	const lines = pageAnswerOf(pageOf(everyLine, page, limit), page, limit);
	return { count: countAnswerOf(count), lines };
}

/** The page inputs of a list tool, `rows` naming what a page holds. */
function pageInputs(rows: string, defaultLimit: number) {
	return {
		page: z.number().int().min(1).optional().describe('The page, from 1 (default 1)'),
		limit: z
			.number()
			.int()
			.min(1)
			.max(LARGEST_PAGE)
			.optional()
			.describe(`${rows} per page (default ${defaultLimit}, at most ${LARGEST_PAGE})`)
	};
}

/** An optional filter on the record of this id. */
function idFilter(description: string) {
	return z.string().uuid().optional().describe(description);
}

/** An optional filter on a document number, which the route compares whole. */
function numberFilter(description: string, longest: number) {
	return z.string().min(1).max(longest).optional().describe(description);
}

function registerAvailabilityTool(server: McpServer): void {
	registerReadTool<AvailabilityArgs>(server, {
		name: 'get_stock_availability',
		description:
			'What is in stock, one row per product variant and location (warehouse): the quantity on hand, reserved, ' +
			'kept back as safety stock, available (on hand less both) and incoming, a page at a time. Filter by location, ' +
			'by variant, or by both for one figure. The rows are of the whole tenant, so name a location to stay in one ' +
			'organization. The route counts nothing: nextPage is set after a full page and may turn out empty. Reads ' +
			'GET /stock-levels under STOCK_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			warehouseId: idFilter('One location (warehouse)'),
			variantId: idFilter('One product variant'),
			...pageInputs('Rows', DEFAULT_PAGE_SIZE)
		},
		metadata: { ...STOCK, permissions: ['STOCK_VIEW'], route: LEVEL_LIST },
		read: (args) => explained('Could not read the stock availability', () => readAvailability(args))
	});
}

function registerItemLocationsTool(server: McpServer): void {
	registerReadTool<ItemLocationsArgs>(server, {
		name: 'find_item_locations',
		description:
			'Where a product variant is held: every location (warehouse) of the tenant with units of it on hand, or that ' +
			'sells it as unlimited, with its quantities, the most available first (an unlimited one is placed by what it ' +
			'has on hand). locationsWithoutUnits counts the locations that stock the variant and have none left. Reads ' +
			'GET /stock-levels under STOCK_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			variantId: z.string().uuid().describe('The product variant to find')
		},
		metadata: { ...STOCK, permissions: ['STOCK_VIEW'], route: LEVEL_LIST },
		read: (args) => explained('Could not find the locations of the item', () => findItemLocations(args))
	});
}

function registerMovementListTool(server: McpServer): void {
	registerReadTool<MovementListArgs>(server, {
		name: 'list_stock_movements',
		description:
			'The stock movements of one product variant at one location, the newest first: what changed the quantity on ' +
			'hand or reserved, by how much, when, and the document that caused it. The route has no further pages: ' +
			'olderNotShown counts the older movements left out, which a higher limit reaches. Reads GET /stock-movements ' +
			'under STOCK_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			variantId: z.string().uuid().describe('The product variant'),
			warehouseId: z.string().uuid().describe('The location (warehouse)'),
			limit: z
				.number()
				.int()
				.min(1)
				.max(MOST_MOVEMENTS)
				.optional()
				.describe(`How many of the newest movements (default ${DEFAULT_PAGE_SIZE}, at most ${MOST_MOVEMENTS})`)
		},
		metadata: { ...STOCK, permissions: ['STOCK_VIEW'], route: MOVEMENT_LIST },
		read: (args) => explained('Could not list the stock movements', () => listMovements(args))
	});
}

function registerTransferListTool(server: McpServer): void {
	registerReadTool<TransferListArgs>(server, {
		name: 'list_stock_transfers',
		description:
			'The stock transfers between locations of the organization, filtered by status, location or number, a page at ' +
			'a time, without their lines (get_stock_transfer answers those). Reads GET /stock-transfers under ' +
			'STOCK_TRANSFER_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			status: z.enum(STOCK_TRANSFER_STATUSES).optional().describe('One status, for example IN_TRANSIT'),
			fromWarehouseId: idFilter('The location the stock leaves'),
			toWarehouseId: idFilter('The location the stock arrives at'),
			number: numberFilter('The whole number of the transfer', 64),
			...pageInputs('Transfers', DEFAULT_PAGE_SIZE)
		},
		metadata: { ...STOCK, permissions: ['STOCK_TRANSFER_VIEW'], route: TRANSFER_LIST },
		read: (args) => explained('Could not list the stock transfers', () => listTransfers(args))
	});
}

function registerTransferTool(server: McpServer): void {
	registerReadTool<TransferArgs>(server, {
		name: 'get_stock_transfer',
		description:
			'One stock transfer with its lines: the locations, status and dates, and per line the variant with the ' +
			'quantity requested, shipped, received and damaged. The lines come a page at a time. Reads ' +
			'GET /stock-transfers/:id and GET /stock-transfer-lines under STOCK_TRANSFER_VIEW, where FEATURE_INVENTORY ' +
			'is on.',
		schema: {
			transferId: z.string().uuid().describe('The transfer, for example an id list_stock_transfers answers'),
			...pageInputs('Lines', LARGEST_PAGE)
		},
		metadata: { ...STOCK, permissions: ['STOCK_TRANSFER_VIEW'], route: TRANSFER, reads: [TRANSFER_LINE_LIST] },
		read: (args) => explained('Could not read the stock transfer', () => readTransfer(args))
	});
}

function registerAdjustmentListTool(server: McpServer): void {
	registerReadTool<AdjustmentListArgs>(server, {
		name: 'list_stock_adjustments',
		description:
			'The manual stock corrections of the organization, each with its location, variant, type, quantity, reason ' +
			'and status, filtered by any of these but the quantity, a page at a time. A DRAFT one has not changed the ' +
			'stock yet. Reads GET /stock-adjustments under STOCK_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			status: z.enum(STOCK_ADJUSTMENT_STATUSES).optional().describe('One status, for example APPLIED'),
			type: z
				.enum(STOCK_ADJUSTMENT_TYPES)
				.optional()
				.describe('One type; SET states the quantity observed, the others the change'),
			warehouseId: idFilter('One location (warehouse)'),
			variantId: idFilter('One product variant'),
			reasonCode: z.string().min(1).max(64).optional().describe('One reason code, whole'),
			number: numberFilter('The whole number of the adjustment', 32),
			...pageInputs('Adjustments', DEFAULT_PAGE_SIZE)
		},
		metadata: { ...STOCK, permissions: ['STOCK_VIEW'], route: ADJUSTMENT_LIST },
		read: (args) => explained('Could not list the stock adjustments', () => listAdjustments(args))
	});
}

function registerReservationListTool(server: McpServer): void {
	registerReadTool<ReservationListArgs>(server, {
		name: 'list_stock_reservations',
		description:
			'The stock reservations of the organization: how much of a variant is held at a location, for which document, ' +
			'and until when, filtered by status, location, variant or document, a page at a time. An ACTIVE one lowers ' +
			'what is available. Reads GET /stock-reservations under STOCK_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			status: z.enum(STOCK_RESERVATION_STATUSES).optional().describe('One status, for example ACTIVE'),
			warehouseId: idFilter('One location (warehouse)'),
			variantId: idFilter('One product variant'),
			referenceType: z
				.enum(STOCK_RESERVATION_REFERENCE_TYPES)
				.optional()
				.describe('The kind of document the stock is held for, for example ORDER'),
			referenceId: idFilter('The document the stock is held for'),
			...pageInputs('Reservations', DEFAULT_PAGE_SIZE)
		},
		metadata: { ...STOCK, permissions: ['STOCK_VIEW'], route: RESERVATION_LIST },
		read: (args) => explained('Could not list the stock reservations', () => listReservations(args))
	});
}

function registerAlertListTool(server: McpServer): void {
	registerReadTool<AlertListArgs>(server, {
		name: 'list_stock_alerts',
		description:
			'The low-stock alert rules of the organization: the variant each watches, the location (none: the sum of all ' +
			'locations), the availability at or below which it fires, whom it notifies and when it last fired, a page at ' +
			'a time. A rule with isActive: false is switched off and never fires. A rule does not say what is in stock ' +
			'now: get_stock_availability does. Reads GET /stock-alerts under STOCK_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			warehouseId: idFilter('Only the rules of this location (warehouse)'),
			variantId: idFilter('Only the rules of this product variant'),
			...pageInputs('Rules', DEFAULT_PAGE_SIZE)
		},
		metadata: { ...STOCK, permissions: ['STOCK_VIEW'], route: ALERT_LIST },
		read: (args) => explained('Could not list the stock alerts', () => listAlerts(args))
	});
}

function registerCountListTool(server: McpServer): void {
	registerReadTool<CountListArgs>(server, {
		name: 'list_stock_counts',
		description:
			'The physical stock counts of the organization: the location, status, mode, dates, lines counted and total ' +
			'variance in units of each (left out of a blind count until it is closed or canceled), filtered by status, ' +
			'mode, location or number, a page at a time, without their lines (get_stock_count answers those). Reads ' +
			'GET /stock-counts under STOCK_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			status: z.enum(STOCK_COUNT_STATUSES).optional().describe('One status, for example COUNTING'),
			mode: z.enum(STOCK_COUNT_MODES).optional().describe('One mode, for example CYCLE'),
			warehouseId: idFilter('One location (warehouse)'),
			number: numberFilter('The whole number of the count', 32),
			...pageInputs('Counts', DEFAULT_PAGE_SIZE)
		},
		metadata: { ...STOCK, permissions: ['STOCK_VIEW'], route: COUNT_LIST },
		read: (args) => explained('Could not list the stock counts', () => listCounts(args))
	});
}

function registerCountTool(server: McpServer): void {
	registerReadTool<CountArgs>(server, {
		name: 'get_stock_count',
		description:
			'One physical stock count with its lines: per line the variant with the quantity expected, counted and ' +
			'recounted, the variance and the status. A blind count (blindCount: true) leaves the expected quantity and the ' +
			'variance out of its lines, and its total variance until it is closed or canceled: do not look them up for the ' +
			'person counting. The lines come a page at a time; a DRAFT count has none yet. Reads GET /stock-counts/:id and ' +
			'GET /stock-counts/:id/lines under STOCK_VIEW, where FEATURE_INVENTORY is on.',
		schema: {
			countId: z.string().uuid().describe('The count, for example an id list_stock_counts answers'),
			...pageInputs('Lines', LARGEST_PAGE)
		},
		metadata: { ...STOCK, permissions: ['STOCK_VIEW'], route: COUNT, reads: [COUNT_LINES] },
		read: (args) => explained('Could not read the stock count', () => readCount(args))
	});
}

/**
 * The stock tools, over the inventory routes. All of them only read: each call runs as the signed-in user, under the
 * route's own permission and feature code.
 */
export function registerStockTools(server: McpServer): void {
	registerAvailabilityTool(server);
	registerItemLocationsTool(server);
	registerMovementListTool(server);
	registerTransferListTool(server);
	registerTransferTool(server);
	registerAdjustmentListTool(server);
	registerReservationListTool(server);
	registerAlertListTool(server);
	registerCountListTool(server);
	registerCountTool(server);
}
