/**
 * The stock tools: each reads the inventory route it declares, as the signed-in user, and writes nothing.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import {
	registerStockTools,
	STOCK_ADJUSTMENT_STATUSES,
	STOCK_ADJUSTMENT_TYPES,
	STOCK_COUNT_MODES,
	STOCK_COUNT_STATUSES,
	STOCK_RESERVATION_REFERENCE_TYPES,
	STOCK_RESERVATION_STATUSES,
	STOCK_TRANSFER_STATUSES
} from './stock';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const VARIANT = '00000000-0000-4000-8000-000000000010';
const MAIN_WAREHOUSE = '00000000-0000-4000-8000-000000000020';
const SHOP = '00000000-0000-4000-8000-000000000021';
const TRANSFER = '00000000-0000-4000-8000-000000000030';
const COUNT = '00000000-0000-4000-8000-000000000040';
const ORDER = '00000000-0000-4000-8000-000000000050';

const SCOPE = { organizationId: ORGANIZATION, tenantId: TENANT };

/** Each stock tool with the route it calls, the permission that route asks for, and what else it reads. */
const TOOLS: Record<string, { route: string; permission: string; reads?: string }> = {
	find_item_locations: { route: '/api/stock-levels', permission: 'STOCK_VIEW' },
	get_stock_availability: { route: '/api/stock-levels', permission: 'STOCK_VIEW' },
	get_stock_count: {
		route: '/api/stock-counts/:id',
		permission: 'STOCK_VIEW',
		reads: '/api/stock-counts/:id/lines'
	},
	get_stock_transfer: {
		route: '/api/stock-transfers/:id',
		permission: 'STOCK_TRANSFER_VIEW',
		reads: '/api/stock-transfer-lines'
	},
	list_stock_adjustments: { route: '/api/stock-adjustments', permission: 'STOCK_VIEW' },
	list_stock_alerts: { route: '/api/stock-alerts', permission: 'STOCK_VIEW' },
	list_stock_counts: { route: '/api/stock-counts', permission: 'STOCK_VIEW' },
	list_stock_movements: { route: '/api/stock-movements', permission: 'STOCK_VIEW' },
	list_stock_reservations: { route: '/api/stock-reservations', permission: 'STOCK_VIEW' },
	list_stock_transfers: { route: '/api/stock-transfers', permission: 'STOCK_TRANSFER_VIEW' }
};
const TOOL_NAMES = Object.keys(TOOLS).sort();

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);
const textOf = (answer: CallAnswer) => answer.content[0].text;

const level = (warehouseId: string, quantity: number, more: Record<string, unknown> = {}) => ({
	levelId: `level-${warehouseId}`,
	warehouseId,
	variantId: VARIANT,
	quantity,
	reservedQuantity: 0,
	safetyStock: 0,
	availableQuantity: quantity,
	incomingQuantity: 0,
	isUnlimited: false,
	...more
});

const rows = (howMany: number) => Array.from({ length: howMany }, (_, index) => ({ id: `row-${index + 1}` }));

async function connectedClient(server: McpServer): Promise<Client> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'Acme assistant', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	return client;
}

describe('the stock tools', () => {
	let server: McpServer;
	let client: Client;
	let get: jest.SpyInstance;
	let writes: jest.SpyInstance[];

	const call = async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	/** The API answers these, by path; a path missing here fails the call that asks for it. */
	const apiAnswers = (answers: Record<string, unknown>) =>
		get.mockImplementation(async (asked: string) => {
			if (!(asked in answers)) {
				throw new Error(`No answer for ${asked}`);
			}
			return answers[asked] as never;
		});

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue(SCOPE);
		get = jest.spyOn(apiClient, 'get').mockResolvedValue({ items: [], total: 0 } as never);
		writes = [
			jest.spyOn(apiClient, 'post'),
			jest.spyOn(apiClient, 'put'),
			jest.spyOn(apiClient, 'patch'),
			jest.spyOn(apiClient, 'delete')
		];
		server = new McpServer({ name: 'stock-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		registerStockTools(server);
		client = await connectedClient(server);
	});

	afterEach(async () => {
		for (const write of writes) {
			expect(write).not.toHaveBeenCalled();
		}
		await client.close();
		await server.close();
		jest.restoreAllMocks();
	});

	it('are ten, all listed as read only', async () => {
		const tools = (await client.listTools()).tools;

		expect(tools.map((tool) => tool.name).sort()).toEqual(TOOL_NAMES);
		expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
		expect(tools[0].annotations).toEqual(TOOL_HINTS.readOnly);
	});

	it.each(TOOL_NAMES)('%s declares its group, feature, route and the permission of that route', (name) => {
		const { route, permission, reads } = TOOLS[name];

		expect(declaredToolMetadata(name)).toEqual({
			group: 'stock',
			feature: 'FEATURE_INVENTORY',
			permissions: [permission],
			route: { method: 'GET', path: route },
			...(reads !== undefined && { reads: [{ method: 'GET', path: reads }] }),
			writes: false,
			preview: 'none',
			derivedEffects: false,
			legacy: false
		});
	});

	describe('get_stock_availability', () => {
		it('asks for the first page of every level when nothing is named', async () => {
			apiAnswers({ '/api/stock-levels': [level(MAIN_WAREHOUSE, 12)] });

			const answer = parsed(await call('get_stock_availability', {}));

			expect(get).toHaveBeenCalledTimes(1);
			expect(get).toHaveBeenCalledWith('/api/stock-levels', { params: { take: 20, skip: 1 } });
			expect(answer).toEqual({ items: [level(MAIN_WAREHOUSE, 12)], page: 1, limit: 20, nextPage: null });
		});

		it('sends the location, the variant and the page as the route reads them: skip is the page number', async () => {
			apiAnswers({ '/api/stock-levels': [] });

			await call('get_stock_availability', {
				warehouseId: MAIN_WAREHOUSE,
				variantId: VARIANT,
				page: 3,
				limit: 100
			});

			expect(get).toHaveBeenCalledWith('/api/stock-levels', {
				params: { warehouseId: MAIN_WAREHOUSE, variantId: VARIANT, take: 100, skip: 3 }
			});
		});

		it('names a next page after a full page only, since the route counts nothing', async () => {
			apiAnswers({ '/api/stock-levels': [level(MAIN_WAREHOUSE, 12), level(SHOP, 3)] });

			expect(parsed(await call('get_stock_availability', { limit: 2 })).nextPage).toBe(2);
			expect(parsed(await call('get_stock_availability', { limit: 3 })).nextPage).toBeNull();
		});
	});

	describe('find_item_locations', () => {
		it('answers the locations that hold the variant, the most available first, and counts the empty ones', async () => {
			const unlimited = level('drop-shipper', 0, { isUnlimited: true });
			const shop = level(SHOP, 3);
			const main = level(MAIN_WAREHOUSE, 12, { reservedQuantity: 4, availableQuantity: 8 });
			const oversold = level('kiosk', -2);
			apiAnswers({ '/api/stock-levels': [unlimited, shop, level('empty', 0), main, oversold] });

			const answer = parsed(await call('find_item_locations', { variantId: VARIANT }));

			expect(get).toHaveBeenCalledWith('/api/stock-levels', {
				params: { variantId: VARIANT, take: 100, skip: 1 }
			});
			expect(answer).toEqual({
				variantId: VARIANT,
				locations: [main, shop, unlimited],
				locationsWithoutUnits: 2
			});
		});

		it('reads every page, so a location past the first hundred is found', async () => {
			const firstPage = Array.from({ length: 100 }, (_, index) => level(`empty-${index}`, 0));
			get.mockImplementation(
				async (_path: string, { params }: { params: { skip: number } }) =>
					(params.skip === 1 ? firstPage : [level(SHOP, 3)]) as never
			);

			const answer = parsed(await call('find_item_locations', { variantId: VARIANT }));

			expect(get).toHaveBeenCalledTimes(2);
			expect(get).toHaveBeenLastCalledWith('/api/stock-levels', {
				params: { variantId: VARIANT, take: 100, skip: 2 }
			});
			expect(answer.locations).toEqual([level(SHOP, 3)]);
			expect(answer.locationsWithoutUnits).toBe(100);
		});
	});

	describe('list_stock_movements', () => {
		it('asks for the newest movements of one variant at one location and says how many are older', async () => {
			apiAnswers({ '/api/stock-movements': { items: rows(20), total: 53 } });

			const answer = parsed(
				await call('list_stock_movements', { variantId: VARIANT, warehouseId: MAIN_WAREHOUSE })
			);

			expect(get).toHaveBeenCalledWith('/api/stock-movements', {
				params: { variantId: VARIANT, warehouseId: MAIN_WAREHOUSE, take: 20 }
			});
			expect(answer).toEqual({ items: rows(20), total: 53, limit: 20, olderNotShown: 33 });
		});

		it('needs both the variant and the location, as the route does', async () => {
			const withoutLocation = await call('list_stock_movements', { variantId: VARIANT });
			const withoutVariant = await call('list_stock_movements', { warehouseId: MAIN_WAREHOUSE });

			expect(withoutLocation.isError).toBe(true);
			expect(withoutVariant.isError).toBe(true);
			expect(get).not.toHaveBeenCalled();
		});
	});

	describe('the lists of the organization', () => {
		const every = (path: string, filters: Record<string, unknown>) =>
			[path, { params: { ...SCOPE, ...filters } }] as const;

		it.each([
			['list_stock_transfers', '/api/stock-transfers'],
			['list_stock_adjustments', '/api/stock-adjustments'],
			['list_stock_reservations', '/api/stock-reservations'],
			['list_stock_alerts', '/api/stock-alerts'],
			['list_stock_counts', '/api/stock-counts']
		])('%s asks for the first page of the signed-in organization', async (name, route) => {
			apiAnswers({ [route]: { items: rows(20), total: 45 } });

			const answer = parsed(await call(name, {}));

			expect(get).toHaveBeenCalledTimes(1);
			expect(get).toHaveBeenCalledWith(...every(route, { take: 20, skip: 1 }));
			expect(answer).toEqual({ items: rows(20), total: 45, page: 1, limit: 20, nextPage: 2 });
		});

		it.each([
			[
				'list_stock_transfers',
				'/api/stock-transfers',
				{ status: 'IN_TRANSIT', fromWarehouseId: MAIN_WAREHOUSE, toWarehouseId: SHOP, number: 'TR-0042' }
			],
			[
				'list_stock_adjustments',
				'/api/stock-adjustments',
				{
					status: 'APPLIED',
					type: 'DAMAGE',
					warehouseId: MAIN_WAREHOUSE,
					variantId: VARIANT,
					reasonCode: 'WATER_DAMAGE',
					number: 'ADJ-0007'
				}
			],
			[
				'list_stock_reservations',
				'/api/stock-reservations',
				{
					status: 'ACTIVE',
					warehouseId: MAIN_WAREHOUSE,
					variantId: VARIANT,
					referenceType: 'ORDER',
					referenceId: ORDER
				}
			],
			['list_stock_alerts', '/api/stock-alerts', { warehouseId: MAIN_WAREHOUSE, variantId: VARIANT }],
			[
				'list_stock_counts',
				'/api/stock-counts',
				{ status: 'COUNTING', mode: 'CYCLE', warehouseId: MAIN_WAREHOUSE, number: 'CNT-0003' }
			]
		])('%s sends every filter as a parameter of its own, with the page', async (name, route, filters) => {
			await call(name, { ...filters, page: 2, limit: 50 });

			expect(get).toHaveBeenCalledWith(...every(route, { ...filters, take: 50, skip: 2 }));
		});

		it('ask nothing of the API when no organization is signed in to', async () => {
			jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT });

			const answer = await call('list_stock_transfers', {});

			expect(answer.isError).toBe(true);
			expect(textOf(answer)).toContain('Could not list the stock transfers');
			expect(get).not.toHaveBeenCalled();
		});
	});

	describe('the figures of a count', () => {
		const header = { id: COUNT, number: 'CNT-0003', countedLineCount: 1 };
		const figures = { varianceUnits: 2, varianceValue: 0 };

		it.each([
			['a blind count being counted', { status: 'COUNTING', blindCount: true }, {}],
			['a blind count in review', { status: 'REVIEW', blindCount: true }, {}],
			['a closed blind count', { status: 'CLOSED', blindCount: true }, { varianceUnits: 2 }],
			['a canceled blind count', { status: 'CANCELED', blindCount: true }, { varianceUnits: 2 }],
			['an open count', { status: 'COUNTING', blindCount: false }, { varianceUnits: 2 }]
		])('of %s are the ones that do not mislead', async (_what, state, shown) => {
			const count = { ...header, ...state, ...figures };
			apiAnswers({
				'/api/stock-counts': { items: [count], total: 1 },
				[`/api/stock-counts/${COUNT}`]: count,
				[`/api/stock-counts/${COUNT}/lines`]: []
			});

			const listed = parsed(await call('list_stock_counts', {}));
			const read = parsed(await call('get_stock_count', { countId: COUNT }));

			expect(listed.items).toEqual([{ ...header, ...state, ...shown }]);
			expect(listed.total).toBe(1);
			expect(read.count).toEqual({ ...header, ...state, ...shown });
		});
	});

	describe('get_stock_transfer', () => {
		const transfer = { id: TRANSFER, number: 'TR-0042', status: 'IN_TRANSIT' };

		it('answers the transfer with a page of its lines', async () => {
			apiAnswers({
				[`/api/stock-transfers/${TRANSFER}`]: transfer,
				'/api/stock-transfer-lines': { items: rows(2), total: 2 }
			});

			const answer = parsed(await call('get_stock_transfer', { transferId: TRANSFER }));

			expect(get).toHaveBeenCalledWith('/api/stock-transfer-lines', {
				params: { transferId: TRANSFER, take: 100, skip: 1 }
			});
			expect(answer).toEqual({
				transfer,
				lines: { items: rows(2), total: 2, page: 1, limit: 100, nextPage: null }
			});
		});

		it('reads no lines of a transfer the caller cannot reach, and gives the reason of the API', async () => {
			get.mockRejectedValue({
				response: { status: 404, data: { message: 'The requested record was not found' } }
			});

			const answer = await call('get_stock_transfer', { transferId: TRANSFER });

			expect(answer.isError).toBe(true);
			expect(textOf(answer)).toContain('Could not read the stock transfer');
			expect(textOf(answer)).toContain('The requested record was not found');
			expect(get).toHaveBeenCalledTimes(1);
		});
	});

	describe('get_stock_count', () => {
		const count = { id: COUNT, number: 'CNT-0003', status: 'COUNTING', blindCount: true };

		it("reads the lines of the count's own route, which withholds what a blind count expects", async () => {
			const blindLine = { id: 'line-1', variantId: VARIANT, countedQuantity: 9, status: 'COUNTED' };
			apiAnswers({
				[`/api/stock-counts/${COUNT}`]: count,
				[`/api/stock-counts/${COUNT}/lines`]: [blindLine]
			});

			const answer = parsed(await call('get_stock_count', { countId: COUNT }));

			expect(get.mock.calls.map(([asked]) => asked)).toEqual([
				`/api/stock-counts/${COUNT}`,
				`/api/stock-counts/${COUNT}/lines`
			]);
			expect(answer).toEqual({
				count,
				lines: { items: [blindLine], total: 1, page: 1, limit: 100, nextPage: null }
			});
		});

		it('pages the lines in one order, whatever order the route answers them in', async () => {
			const lines = ['c', 'a', 'd', 'b', 'e'].map((id) => ({ id }));
			get.mockImplementation(
				async (asked: string) => (asked.endsWith('/lines') ? [...lines].reverse() : count) as never
			);

			const first = parsed(await call('get_stock_count', { countId: COUNT, limit: 2 }));
			const last = parsed(await call('get_stock_count', { countId: COUNT, limit: 2, page: 3 }));

			expect(first.lines).toEqual({
				items: [{ id: 'a' }, { id: 'b' }],
				total: 5,
				page: 1,
				limit: 2,
				nextPage: 2
			});
			expect(last.lines).toEqual({ items: [{ id: 'e' }], total: 5, page: 3, limit: 2, nextPage: null });
		});
	});

	it.each([
		['get_stock_availability', { limit: 101 }],
		['get_stock_availability', { warehouseId: 'main' }],
		['find_item_locations', {}],
		['list_stock_movements', { variantId: VARIANT, warehouseId: SHOP, limit: 501 }],
		['list_stock_transfers', { status: 'SHIPPED' }],
		['list_stock_transfers', { limit: 0 }],
		['list_stock_adjustments', { number: 'A'.repeat(33) }],
		['list_stock_reservations', { referenceType: 'INVOICE' }],
		['list_stock_counts', { page: 0 }],
		['get_stock_count', { countId: 'CNT-0003' }]
	])('%s refuses %j before it asks the API', async (name, args) => {
		const answer = await call(name, args);

		expect(answer.isError).toBe(true);
		expect(get).not.toHaveBeenCalled();
	});

	it('gives the reason of the API when the caller may not see stock', async () => {
		get.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden resource' } } });

		const answer = await call('get_stock_availability', {});

		expect(answer.isError).toBe(true);
		expect(textOf(answer)).toContain('Could not read the stock availability');
		expect(textOf(answer)).toContain('Forbidden resource');
	});
});

describe('the values the stock filters accept', () => {
	const ENUMS = path.resolve(__dirname, '../../../../plugins/inventory/src/lib/inventory.enums.ts');

	/** The values of an enum of the API, read from its source: this package does not depend on the inventory plugin. */
	function valuesOf(name: string): string[] {
		const source = fs.readFileSync(ENUMS, 'utf8');
		const [, body] = source.match(new RegExp(`export enum ${name} \\{([^}]*)\\}`)) ?? [];
		return [...(body ?? '').matchAll(/= '([A-Z_]+)'/g)].map(([, value]) => value);
	}

	it.each([
		['StockTransferStatus', STOCK_TRANSFER_STATUSES],
		['StockAdjustmentStatus', STOCK_ADJUSTMENT_STATUSES],
		['StockAdjustmentType', STOCK_ADJUSTMENT_TYPES],
		['StockReservationStatus', STOCK_RESERVATION_STATUSES],
		['StockReservationReferenceType', STOCK_RESERVATION_REFERENCE_TYPES],
		['StockCountStatus', STOCK_COUNT_STATUSES],
		['StockCountMode', STOCK_COUNT_MODES]
	])('are those of %s in the API', (name, values) => {
		expect([...values]).toEqual(valuesOf(name));
	});
});
