/**
 * The purchasing tools that read: each reads the purchasing route it declares, as the signed-in user, and writes
 * nothing.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { registerPurchasingTools } from './purchasing';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const ORDER = '00000000-0000-4000-8000-000000000020';
const VENDOR = '00000000-0000-4000-8000-000000000030';
const TERM = '00000000-0000-4000-8000-000000000040';

const READ_TOOLS = ['purchasing_get_vendor_term', 'purchasing_list_vendor_terms', 'purchasing_order_status'];

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

const acmeOrder = { id: ORDER, number: 'PO-0042', status: 'SENT', version: 3, vendor: { id: VENDOR, name: 'Acme' } };
const acmeFlow = {
	purchaseOrder: { purchaseOrderId: ORDER, number: 'PO-0042', status: 'SENT', version: 3 },
	lines: []
};

/** An answer of the API for each path these specs read. */
function answerFor(path: string): unknown {
	if (path === '/api/purchase-orders') {
		return { items: [{ id: ORDER }], total: 1 };
	}
	if (path === `/api/purchase-orders/${ORDER}`) {
		return acmeOrder;
	}
	if (path === `/api/purchase-orders/${ORDER}/flow`) {
		return acmeFlow;
	}
	if (path === '/api/vendor-product-terms') {
		return { items: [{ id: TERM, vendorId: VENDOR, unitCost: '4.200000' }], total: 45 };
	}
	if (path === `/api/vendor-product-terms/${TERM}`) {
		return { id: TERM, vendorId: VENDOR, unitCost: '4.200000' };
	}
	throw new Error(`No answer for ${path}`);
}

async function connectedClient(server: McpServer): Promise<Client> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'Acme assistant', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	return client;
}

describe('the purchasing tools that read', () => {
	let server: McpServer;
	let client: Client;
	let get: jest.SpyInstance;
	let writes: jest.SpyInstance[];

	const call = async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => answerFor(path) as never);
		writes = [
			jest.spyOn(apiClient, 'post'),
			jest.spyOn(apiClient, 'put'),
			jest.spyOn(apiClient, 'patch'),
			jest.spyOn(apiClient, 'delete')
		];
		server = new McpServer({ name: 'purchasing-reads-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		registerPurchasingTools(server);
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

	it('are listed with read-only hints and declare their purchasing route, permission and feature', async () => {
		const tools = (await client.listTools()).tools.filter((tool) => READ_TOOLS.includes(tool.name));

		expect(tools.map((tool) => tool.name).sort()).toEqual(READ_TOOLS);
		expect(tools.map((tool) => tool.annotations)).toEqual([
			TOOL_HINTS.readOnly,
			TOOL_HINTS.readOnly,
			TOOL_HINTS.readOnly
		]);
		expect(declaredToolMetadata('purchasing_order_status')).toEqual({
			group: 'purchasing',
			feature: 'FEATURE_PURCHASING',
			permissions: ['PURCHASE_ORDERS_VIEW'],
			route: { method: 'GET', path: '/api/purchase-orders/:id' },
			reads: [
				{ method: 'GET', path: '/api/purchase-orders/:id/flow' },
				{ method: 'GET', path: '/api/purchase-orders' }
			],
			writes: false,
			preview: 'none',
			derivedEffects: false,
			legacy: false
		});
		expect(declaredToolMetadata('purchasing_list_vendor_terms')).toEqual(
			expect.objectContaining({
				permissions: ['VENDOR_TERMS_VIEW'],
				route: { method: 'GET', path: '/api/vendor-product-terms' }
			})
		);
		expect(declaredToolMetadata('purchasing_get_vendor_term')).toEqual(
			expect.objectContaining({
				permissions: ['VENDOR_TERMS_VIEW'],
				route: { method: 'GET', path: '/api/vendor-product-terms/:id' }
			})
		);
	});

	it('answers the status of an order named by id: the order and its document flow', async () => {
		const answer = await call('purchasing_order_status', { purchaseOrderId: ORDER });

		expect(parsed(answer)).toEqual({ order: acmeOrder, flow: acmeFlow });
		expect(get.mock.calls.map(([path]) => path)).toEqual([
			`/api/purchase-orders/${ORDER}`,
			`/api/purchase-orders/${ORDER}/flow`
		]);
	});

	it("finds an order named by its number among the caller's organization's orders", async () => {
		const answer = await call('purchasing_order_status', { number: 'PO-0042' });

		expect(parsed(answer).order).toEqual(acmeOrder);
		expect(get).toHaveBeenNthCalledWith(1, '/api/purchase-orders', {
			params: { where: { organizationId: ORGANIZATION, tenantId: TENANT, number: 'PO-0042' }, take: 1, skip: 0 }
		});
	});

	it('refuses a call that names no order, and says when no order has that number', async () => {
		const unnamed = await call('purchasing_order_status', {});
		get.mockResolvedValueOnce({ items: [], total: 0 } as never);
		const unknown = await call('purchasing_order_status', { number: 'PO-9999' });

		expect(unnamed.isError).toBe(true);
		expect(unnamed.content[0].text).toContain('Name the purchase order: its purchaseOrderId or its number');
		expect(unknown.isError).toBe(true);
		expect(unknown.content[0].text).toContain('No purchase order numbered PO-9999 in this organization');
		expect(get).toHaveBeenCalledTimes(1);
	});

	it("answers a refusal with the API's reason", async () => {
		const refusal = Object.assign(new Error('Request failed with status code 404'), {
			response: {
				status: 404,
				data: { message: `PURCHASE_ORDER_NOT_FOUND: purchase order '${ORDER}' could not be found.` }
			}
		});
		get.mockRejectedValueOnce(refusal);

		const answer = await call('purchasing_order_status', { purchaseOrderId: ORDER });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not read the purchase order');
		expect(answer.content[0].text).toContain('PURCHASE_ORDER_NOT_FOUND');
	});

	it('lists the vendor terms of the organization by its filters, a page at a time, with the next page', async () => {
		const answer = await call('purchasing_list_vendor_terms', { vendorId: VENDOR, status: 'ACTIVE', page: 2 });

		expect(get).toHaveBeenCalledWith('/api/vendor-product-terms', {
			params: {
				where: {
					organizationId: ORGANIZATION,
					tenantId: TENANT,
					vendorId: VENDOR,
					variantId: undefined,
					status: 'ACTIVE',
					currency: undefined,
					vendorProductCode: undefined
				},
				take: 20,
				skip: 20
			}
		});
		expect(parsed(answer)).toEqual({
			items: [{ id: TERM, vendorId: VENDOR, unitCost: '4.200000' }],
			total: 45,
			page: 2,
			limit: 20,
			nextPage: 3
		});
	});

	it('answers no next page on the last page of the vendor terms', async () => {
		const answer = await call('purchasing_list_vendor_terms', { page: 3 });

		expect(parsed(answer).nextPage).toBeNull();
	});

	it('reads one vendor term by id', async () => {
		const answer = await call('purchasing_get_vendor_term', { id: TERM });

		expect(parsed(answer)).toEqual({ id: TERM, vendorId: VENDOR, unitCost: '4.200000' });
		expect(get).toHaveBeenCalledWith(`/api/vendor-product-terms/${TERM}`);
	});
});
