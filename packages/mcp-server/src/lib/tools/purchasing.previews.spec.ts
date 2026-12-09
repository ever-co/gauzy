/**
 * The purchasing tools that write: sending an order and recording a receipt each answer a preview read from the
 * order and write nothing, unless called with `preview: false` and an idempotency key; a commit sends only the fields
 * of the route's DTO.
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
const WAREHOUSE = '00000000-0000-4000-8000-000000000040';
const OTHER_WAREHOUSE = '00000000-0000-4000-8000-000000000041';
const LINE_A = '00000000-0000-4000-8000-000000000051';
const LINE_B = '00000000-0000-4000-8000-000000000052';
const LINE_ELSEWHERE = '00000000-0000-4000-8000-000000000059';
const VARIANT_A = '00000000-0000-4000-8000-000000000061';
const VARIANT_B = '00000000-0000-4000-8000-000000000062';

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

interface Bench {
	order: Record<string, unknown>;
	flow: { purchaseOrder: Record<string, unknown>; lines: Array<Record<string, unknown>> };
}

/** Marie's order PO-0042 at Acme: approved, still a draft, two lines. */
function draftOrder(): Record<string, unknown> {
	return {
		id: ORDER,
		number: 'PO-0042',
		status: 'DRAFT',
		version: 3,
		approvedAt: '2026-11-28T10:00:00.000Z',
		vendorId: VENDOR,
		vendor: { id: VENDOR, name: 'Acme', email: 'orders@acme.example' },
		currency: 'EUR',
		grandTotal: '120.000000',
		note: null,
		lines: [{ id: LINE_A }, { id: LINE_B }]
	};
}

function flowLine(id: string, variantId: string, quantity: string, received: string, open: string) {
	return {
		purchaseOrderLineId: id,
		variantId,
		quantity,
		receivedQuantity: received,
		damagedQuantity: '0.000000',
		billedQuantity: '0.000000',
		openQuantity: open
	};
}

/** The flow of PO-0042 once sent and partly received: 4 of 10 on line A, nothing yet of the 5 on line B. */
function partlyReceivedFlow(): Bench['flow'] {
	return {
		purchaseOrder: {
			purchaseOrderId: ORDER,
			number: 'PO-0042',
			status: 'PARTIALLY_RECEIVED',
			vendorId: VENDOR,
			warehouseId: WAREHOUSE,
			currency: 'EUR',
			grandTotal: '120.000000',
			version: 4
		},
		lines: [
			flowLine(LINE_A, VARIANT_A, '10.000000', '4.000000', '6.000000'),
			flowLine(LINE_B, VARIANT_B, '5.000000', '0.000000', '5.000000')
		]
	};
}

async function connectedClient(server: McpServer): Promise<Client> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'Acme assistant', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	return client;
}

describe('the purchasing tools that write', () => {
	let server: McpServer;
	let client: Client;
	let bench: Bench;
	let get: jest.SpyInstance;
	let post: jest.SpyInstance;

	const call = async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		bench = { order: draftOrder(), flow: partlyReceivedFlow() };
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
			if (path === `/api/purchase-orders/${ORDER}`) {
				return bench.order as never;
			}
			if (path === `/api/purchase-orders/${ORDER}/flow`) {
				return bench.flow as never;
			}
			throw new Error(`No answer for ${path}`);
		});
		post = jest.spyOn(apiClient, 'post').mockResolvedValue({ id: 'written' } as never);
		server = new McpServer({ name: 'purchasing-previews-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		registerPurchasingTools(server);
		client = await connectedClient(server);
	});

	afterEach(async () => {
		await client.close();
		await server.close();
		jest.restoreAllMocks();
	});

	it('are listed with preview true by default, and declare a domain preview over their route', async () => {
		const tools = (await client.listTools()).tools;
		const send = tools.find((tool) => tool.name === 'purchasing_send_order');
		const receipt = tools.find((tool) => tool.name === 'purchasing_record_receipt');
		const defaultOf = (properties: unknown) =>
			(properties as Record<string, { default?: unknown }>)['preview'].default;

		expect(defaultOf(send.inputSchema.properties)).toBe(true);
		expect(defaultOf(receipt.inputSchema.properties)).toBe(true);
		expect(send.inputSchema.required).toEqual(['purchaseOrderId']);
		expect(receipt.inputSchema.required).toEqual(['purchaseOrderId', 'lines']);
		expect(send.annotations).toEqual(TOOL_HINTS.destructive);
		expect(receipt.annotations).toEqual(TOOL_HINTS.write);
		expect(declaredToolMetadata('purchasing_send_order')).toEqual({
			group: 'purchasing',
			feature: 'FEATURE_PURCHASING',
			permissions: ['PURCHASE_ORDERS_SEND', 'PURCHASE_ORDERS_VIEW'],
			route: { method: 'POST', path: '/api/purchase-orders/:id/send' },
			reads: [{ method: 'GET', path: '/api/purchase-orders/:id' }],
			writes: true,
			preview: 'domain',
			derivedEffects: true,
			legacy: false
		});
		expect(declaredToolMetadata('purchasing_record_receipt')).toEqual(
			expect.objectContaining({
				permissions: ['GOODS_RECEIPTS_CREATE', 'PURCHASE_ORDERS_VIEW'],
				route: { method: 'POST', path: '/api/goods-receipts' },
				reads: [{ method: 'GET', path: '/api/purchase-orders/:id/flow' }],
				writes: true,
				preview: 'domain'
			})
		);
	});

	describe('purchasing_send_order', () => {
		it('previews the sending of an approved draft from the order, and writes nothing', async () => {
			const answer = await call('purchasing_send_order', { purchaseOrderId: ORDER, email: 'buyer@acme.example' });

			expect(answer.isError).toBeFalsy();
			expect(parsed(answer)).toEqual({
				preview: true,
				effects: {
					purchaseOrder: {
						id: ORDER,
						number: 'PO-0042',
						version: 3,
						vendorId: VENDOR,
						supplier: 'Acme',
						currency: 'EUR',
						grandTotal: '120.000000',
						lineCount: 2
					},
					status: { from: 'DRAFT', to: 'SENT' },
					sentTo: 'buyer@acme.example',
					note: null
				},
				warnings: [],
				previewToken: expect.any(String)
			});
			expect(get).toHaveBeenCalledWith(`/api/purchase-orders/${ORDER}`);
			expect(post).not.toHaveBeenCalled();
		});

		it('warns when the route would refuse: the order is no longer a draft, or not approved', async () => {
			bench.order = { ...draftOrder(), status: 'SENT', approvedAt: null };

			const answer = await call('purchasing_send_order', { purchaseOrderId: ORDER });

			expect(parsed(answer).warnings).toEqual([
				'Purchase order PO-0042 is SENT: only a draft is sent, so the route will refuse it.',
				'Purchase order PO-0042 is not approved: the route will refuse to send it until it is.'
			]);
			expect(post).not.toHaveBeenCalled();
		});

		it('commits on preview: false, sending only the fields of the send DTO', async () => {
			bench.order = { ...draftOrder(), status: 'SENT' };
			post.mockResolvedValueOnce(bench.order as never);

			const answer = await call('purchasing_send_order', {
				purchaseOrderId: ORDER,
				email: 'buyer@acme.example',
				note: 'Deliver to dock 2',
				preview: false,
				idempotencyKey: 'send-po-0042'
			});

			expect(parsed(answer)).toEqual({ preview: false, committed: true, result: bench.order });
			expect(post).toHaveBeenCalledTimes(1);
			expect(post.mock.calls[0]).toEqual([
				`/api/purchase-orders/${ORDER}/send`,
				{ email: 'buyer@acme.example', note: 'Deliver to dock 2' }
			]);
		});

		it('refuses a commit whose preview no longer matches the order, and sends nothing', async () => {
			const { previewToken } = parsed(await call('purchasing_send_order', { purchaseOrderId: ORDER }));
			bench.order = { ...draftOrder(), version: 4 };

			const answer = await call('purchasing_send_order', {
				purchaseOrderId: ORDER,
				preview: false,
				idempotencyKey: 'send-po-0042-again',
				previewToken
			});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('the effects changed since the preview');
			expect(post).not.toHaveBeenCalled();
		});

		it("answers a refusal of the send route with the API's reason", async () => {
			const refusal = Object.assign(new Error('Request failed with status code 409'), {
				response: { status: 409, data: { message: 'PURCHASE_ORDER_NOT_APPROVED: it cannot be sent.' } }
			});
			post.mockRejectedValueOnce(refusal);

			const answer = await call('purchasing_send_order', {
				purchaseOrderId: ORDER,
				preview: false,
				idempotencyKey: 'send-po-0042-refused'
			});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('Could not send the purchase order');
			expect(answer.content[0].text).toContain('PURCHASE_ORDER_NOT_APPROVED');
		});
	});

	describe('purchasing_record_receipt', () => {
		/** Two batches of line A (one with a damaged unit) and all of line B. */
		const delivery = {
			purchaseOrderId: ORDER,
			lines: [
				{ purchaseOrderLineId: LINE_A, quantity: '3', batchNumber: 'LOT-1' },
				{ purchaseOrderLineId: LINE_A, quantity: '2.5', damagedQuantity: '0.5', batchNumber: 'LOT-2' },
				{ purchaseOrderLineId: LINE_B, quantity: '5' }
			],
			note: 'Two pallets'
		};

		it('previews per order line what arrives and what stays open, summing the entries of a line, and writes nothing', async () => {
			const answer = await call('purchasing_record_receipt', delivery);

			expect(answer.isError).toBeFalsy();
			expect(parsed(answer)).toEqual({
				preview: true,
				effects: {
					purchaseOrder: { id: ORDER, number: 'PO-0042', status: 'PARTIALLY_RECEIVED', version: 4 },
					warehouseId: WAREHOUSE,
					receivedAt: null,
					lines: [
						{
							purchaseOrderLineId: LINE_A,
							variantId: VARIANT_A,
							ordered: '10.000000',
							received: '4.000000',
							damaged: '0.000000',
							open: '6.000000',
							arriving: '5.500000',
							arrivingDamaged: '0.500000',
							openAfter: '0.000000',
							overReceipt: '0.000000'
						},
						{
							purchaseOrderLineId: LINE_B,
							variantId: VARIANT_B,
							ordered: '5.000000',
							received: '0.000000',
							damaged: '0.000000',
							open: '5.000000',
							arriving: '5.000000',
							arrivingDamaged: '0.000000',
							openAfter: '0.000000',
							overReceipt: '0.000000'
						}
					]
				},
				warnings: [],
				previewToken: expect.any(String)
			});
			expect(get).toHaveBeenCalledWith(`/api/purchase-orders/${ORDER}/flow`);
			expect(post).not.toHaveBeenCalled();
		});

		it('warns of a line of another order, a line with no quantity and a line past its open quantity', async () => {
			const answer = await call('purchasing_record_receipt', {
				purchaseOrderId: ORDER,
				lines: [
					{ purchaseOrderLineId: LINE_A, quantity: '8' },
					{ purchaseOrderLineId: LINE_B, quantity: '0' },
					{ purchaseOrderLineId: LINE_ELSEWHERE, quantity: '1' }
				]
			});
			const { effects, warnings } = parsed(answer);

			expect(warnings).toEqual([
				`Line ${LINE_A}: 8.000000 arriving against 6.000000 open: the route accepts the excess only within the over-receipt allowance in force for the line.`,
				`An entry of line ${LINE_B} receives no quantity: the route will refuse this receipt.`,
				`Line ${LINE_ELSEWHERE} is not a line of purchase order PO-0042: the route will refuse this receipt.`
			]);
			expect(effects.lines.map((line: { openAfter: string }) => line.openAfter)).toEqual([
				'0.000000',
				'5.000000'
			]);
			expect(effects.lines.map((line: { overReceipt: string }) => line.overReceipt)).toEqual([
				'2.000000',
				'0.000000'
			]);
			expect(post).not.toHaveBeenCalled();
		});

		it('warns of an entry with no quantity beside a positive entry of the same line, as the route refuses it', async () => {
			const answer = await call('purchasing_record_receipt', {
				purchaseOrderId: ORDER,
				lines: [
					{ purchaseOrderLineId: LINE_A, quantity: '0' },
					{ purchaseOrderLineId: LINE_A, quantity: '1' }
				]
			});

			expect(parsed(answer).warnings).toEqual([
				`An entry of line ${LINE_A} receives no quantity: the route will refuse this receipt.`
			]);
			expect(post).not.toHaveBeenCalled();
		});

		it('previews nothing open after a delivery within the allowance, the quantity past it shown apart', async () => {
			bench.flow.lines[0] = flowLine(LINE_A, VARIANT_A, '10.000000', '0.000000', '10.000000');

			const answer = await call('purchasing_record_receipt', {
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: LINE_A, quantity: '10.5' }],
				overReceiptTolerance: '0.05'
			});
			const [line] = parsed(answer).effects.lines;

			expect(line).toEqual(
				expect.objectContaining({
					open: '10.000000',
					arriving: '10.500000',
					openAfter: '0.000000',
					overReceipt: '0.500000'
				})
			);
			expect(post).not.toHaveBeenCalled();
		});

		it('warns when the order is not one goods are received against', async () => {
			bench.flow.purchaseOrder.status = 'DRAFT';

			const answer = await call('purchasing_record_receipt', delivery);

			expect(parsed(answer).warnings).toEqual([
				'Purchase order PO-0042 is DRAFT: goods are received only against an order that was sent and is not received in full, so the route will refuse this receipt.'
			]);
		});

		it("warns of a location other than the order's, and shows the location the receipt names", async () => {
			const answer = await call('purchasing_record_receipt', { ...delivery, warehouseId: OTHER_WAREHOUSE });
			const { effects, warnings } = parsed(answer);

			expect(effects.warehouseId).toBe(OTHER_WAREHOUSE);
			expect(warnings).toEqual([
				`Purchase order PO-0042 receives at ${WAREHOUSE}: the route will refuse goods received at ${OTHER_WAREHOUSE}.`
			]);
		});

		it('commits on preview: false with the fields of the receipt DTO and the key as its Idempotency-Key', async () => {
			const { previewToken } = parsed(await call('purchasing_record_receipt', delivery));

			const committed = await call('purchasing_record_receipt', {
				...delivery,
				preview: false,
				idempotencyKey: 'receipt-po-0042-1',
				previewToken
			});

			expect(parsed(committed)).toEqual({ preview: false, committed: true, result: { id: 'written' } });
			expect(post).toHaveBeenCalledTimes(1);
			const [path, body, config] = post.mock.calls[0];
			expect(path).toBe('/api/goods-receipts');
			expect(JSON.parse(JSON.stringify(body))).toEqual({
				purchaseOrderId: ORDER,
				note: 'Two pallets',
				lines: delivery.lines
			});
			expect(config).toEqual({ headers: { 'Idempotency-Key': 'receipt-po-0042-1' } });
		});

		it('refuses a commit once the order received goods since the preview, and records nothing', async () => {
			const { previewToken } = parsed(await call('purchasing_record_receipt', delivery));
			bench.flow = partlyReceivedFlow();
			bench.flow.purchaseOrder.version = 5;
			bench.flow.lines[1] = flowLine(LINE_B, VARIANT_B, '5.000000', '5.000000', '0.000000');

			const answer = await call('purchasing_record_receipt', {
				...delivery,
				preview: false,
				idempotencyKey: 'receipt-po-0042-2',
				previewToken
			});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('the effects changed since the preview');
			expect(post).not.toHaveBeenCalled();
		});

		it('refuses a key shorter than the receipt route takes, and records nothing', async () => {
			const answer = await call('purchasing_record_receipt', {
				...delivery,
				preview: false,
				idempotencyKey: 'po-42'
			});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('an idempotencyKey of at least 8 characters');
			expect(post).not.toHaveBeenCalled();
		});

		it('refuses a quantity that is not an exact decimal, before any call to the API', async () => {
			const signed = await call('purchasing_record_receipt', {
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: LINE_A, quantity: '-2' }]
			});
			const exponent = await call('purchasing_record_receipt', {
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: LINE_A, quantity: '1e3' }]
			});

			expect(signed.isError).toBe(true);
			expect(exponent.isError).toBe(true);
			expect(get).not.toHaveBeenCalled();
			expect(post).not.toHaveBeenCalled();
		});
	});
});
