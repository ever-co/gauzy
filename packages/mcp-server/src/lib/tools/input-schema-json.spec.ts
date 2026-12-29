/**
 * Regression: MCP tools/list converts every tool inputSchema with the Zod toJSONSchema helper.
 * z.date() throws "Date cannot be represented in JSON Schema" and fails the whole list.
 *
 * Env for mcp-server module load is set in packages/mcp-server/jest.config.ts.
 */
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TOOLS_REGISTRY } from '../config/tools-registry';
import { registerEmployeeTools } from './employees';
import { registerAllMcpTools } from './register-all-tools';
import { registerTaxTools } from './tax';
import { createMcpServer } from '../mcp-server';

/** Floor based on current production tool surface; bump if modules are removed intentionally. */
const MIN_REGISTERED_TOOLS = 300;
const MIN_TOOLS_WITH_INPUT_SCHEMA = 280;

type CapturedTool = {
	name: string;
	inputSchema?: z.ZodTypeAny;
};

type ForRangeDateFields = {
	properties?: {
		forRange?: {
			properties?: {
				startDate?: { type?: string; format?: string };
				endDate?: { type?: string; format?: string };
			};
		};
	};
};

type ReceiptSchema = {
	required?: string[];
	properties?: {
		lines?: { items?: { required?: string[]; properties?: { quantity?: { pattern?: string } } } };
	};
};

type CommerceSchema = {
	required?: string[];
	properties?: Record<string, { type?: string; format?: string; enum?: string[] }>;
};

type StockSchema = {
	required?: string[];
	properties?: Record<string, { format?: string; enum?: string[]; maximum?: number }>;
};

type TaxDetermineSchema = {
	required?: string[];
	properties?: {
		amount?: { type?: string; pattern?: string };
		documentDirection?: { enum?: string[] };
	};
};

type SubscriptionWriteSchema = {
	required?: string[];
	properties?: Record<string, { type?: string; format?: string; pattern?: string; default?: unknown }> & {
		items?: { items?: { required?: string[] } };
	};
};

type ConsoleSchema = {
	required?: string[];
	properties?: Record<
		string,
		{
			format?: string;
			maxLength?: number;
			maxItems?: number;
			enum?: string[];
			default?: unknown;
			items?: { format?: string };
		}
	>;
};

type JsonRpcResponse = {
	jsonrpc: '2.0';
	id?: number | string;
	result?: {
		tools?: Array<{
			name: string;
			inputSchema?: ForRangeDateFields;
		}>;
		serverInfo?: { name?: string };
	};
	error?: { code: number; message: string; data?: unknown };
};

function isZodShape(value: unknown): value is Record<string, z.ZodTypeAny> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function expectForRangeIsoDateTime(schema: ForRangeDateFields | undefined) {
	expect(schema?.properties?.forRange?.properties?.startDate?.type).toBe('string');
	expect(schema?.properties?.forRange?.properties?.endDate?.type).toBe('string');
	expect(schema?.properties?.forRange?.properties?.startDate?.format).toBe('date-time');
	expect(schema?.properties?.forRange?.properties?.endDate?.format).toBe('date-time');
}

function createCapturingServer(): { server: McpServer; tools: CapturedTool[] } {
	const tools: CapturedTool[] = [];

	const capture = (name: string, inputSchema?: z.ZodTypeAny) => {
		tools.push({ name, inputSchema });
	};

	const server = {
		registerTool: (name: string, config: { inputSchema?: z.ZodTypeAny }) => {
			capture(name, config?.inputSchema);
		},
		/**
		 * Legacy SDK API still used by some modules (e.g. tasks.ts).
		 * Supported:
		 * - tool(name, description, callback) — no input schema
		 * - tool(name, description, paramsShape, callback) — Zod shape object
		 * - tool(name, description, paramsShape, annotations, callback) — the same, with the tool's hints
		 * Anything else throws so schemas cannot be dropped silently.
		 */
		tool: (...args: unknown[]) => {
			const name = String(args[0] ?? '<unknown>');
			const description = args[1];
			const third = args[2];
			const fourth = args[3];
			const fifth = args[4];

			if (typeof description !== 'string') {
				throw new Error(`Unrecognized server.tool() signature for "${name}": expected description string`);
			}

			if (typeof third === 'function' && fourth === undefined) {
				capture(name);
				return;
			}

			if (isZodShape(third) && typeof fourth === 'function') {
				capture(name, z.object(third));
				return;
			}

			const hintsThenCallback = typeof fourth === 'object' && typeof fifth === 'function';
			if (isZodShape(third) && hintsThenCallback) {
				capture(name, z.object(third));
				return;
			}

			throw new Error(
				`Unrecognized server.tool() signature for "${name}" (argCount=${args.length}). ` +
					'Update the capturing mock — do not silently skip schemas.'
			);
		}
	} as unknown as McpServer;

	return { server, tools };
}

async function waitForJsonRpcResponse(
	transport: InMemoryTransport,
	id: number,
	// Below Jest's default 5s test timeout (@nx/jest/preset) so this message wins on hang.
	timeoutMs = 4000
): Promise<JsonRpcResponse> {
	return await new Promise<JsonRpcResponse>((resolve, reject) => {
		const previous = transport.onmessage;

		const timer = setTimeout(() => {
			transport.onmessage = previous;
			reject(new Error(`Timed out waiting for JSON-RPC response id=${id}`));
		}, timeoutMs);

		transport.onmessage = (message, extra) => {
			if (typeof previous === 'function') {
				previous(message, extra);
			}

			const response = message as JsonRpcResponse;
			if (response?.id === id) {
				clearTimeout(timer);
				transport.onmessage = previous;
				resolve(response);
			}
		};
	});
}

describe('MCP tool input schemas JSON Schema conversion', () => {
	it('converts every registered tool inputSchema via z.toJSONSchema (tools/list path)', () => {
		const { server, tools } = createCapturingServer();
		registerAllMcpTools(server);

		expect(tools.length).toBeGreaterThanOrEqual(MIN_REGISTERED_TOOLS);
		expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);

		const withSchema = tools.filter((tool) => tool.inputSchema);
		expect(withSchema.length).toBeGreaterThanOrEqual(MIN_TOOLS_WITH_INPUT_SCHEMA);

		const failures: string[] = [];

		for (const tool of withSchema) {
			try {
				z.toJSONSchema(tool.inputSchema!, { io: 'input' });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				failures.push(`${tool.name}: ${message}`);
			}
		}

		expect(failures).toEqual([]);
	});

	it('converts the input schemas of the purchasing group once it is switched on', () => {
		const switched = process.env.GAUZY_MCP_TOOLS_PURCHASING;
		process.env.GAUZY_MCP_TOOLS_PURCHASING = 'true';
		const { server, tools } = createCapturingServer();
		try {
			registerAllMcpTools(server);
		} finally {
			if (switched === undefined) {
				delete process.env.GAUZY_MCP_TOOLS_PURCHASING;
			} else {
				process.env.GAUZY_MCP_TOOLS_PURCHASING = switched;
			}
		}
		const purchasing = tools.filter((tool) => tool.name.startsWith('purchasing_'));
		const schemaOf = (tool: CapturedTool) => z.toJSONSchema(tool.inputSchema ?? z.object({}), { io: 'input' });
		const schemas = purchasing.map(schemaOf);
		const receiptIndex = purchasing.findIndex((tool) => tool.name === 'purchasing_record_receipt');
		const receipt = schemas[receiptIndex] as ReceiptSchema;

		expect(purchasing.map((tool) => tool.name).sort()).toEqual([
			'purchasing_get_vendor_term',
			'purchasing_list_vendor_terms',
			'purchasing_order_status',
			'purchasing_record_receipt',
			'purchasing_send_order'
		]);
		expect(receipt.required).toEqual(['purchaseOrderId', 'lines']);
		expect(receipt.properties?.lines?.items?.required).toEqual(['purchaseOrderLineId', 'quantity']);
		expect(receipt.properties?.lines?.items?.properties?.quantity?.pattern).toBeDefined();
	});

	it('converts the input schemas of the pricing and promotions groups once they are switched on', () => {
		const saved = { ...process.env };
		process.env.GAUZY_MCP_TOOLS_PRICING = 'true';
		process.env.GAUZY_MCP_TOOLS_PROMOTIONS = 'true';
		const { server, tools } = createCapturingServer();
		try {
			registerAllMcpTools(server);
		} finally {
			process.env = saved;
		}
		const names = ['get_gift_card_balance', 'list_promotions', 'simulate_price_list', 'validate_coupon'];
		const commerce = tools.filter((tool) => names.includes(tool.name));
		const schemaOf = (tool: CapturedTool) => z.toJSONSchema(tool.inputSchema ?? z.object({}), { io: 'input' });
		const schemas = new Map(commerce.map((tool) => [tool.name, schemaOf(tool) as CommerceSchema]));
		const simulation = schemas.get('simulate_price_list');

		expect([...schemas.keys()].sort()).toEqual(names);
		expect(simulation?.required).toEqual(['priceListId', 'variantIds', 'currency']);
		expect(simulation?.properties?.quantity?.type).toBe('string');
		expect(simulation?.properties?.date?.format).toBe('date-time');
		expect(schemas.get('list_promotions')?.properties?.status?.enum).toEqual([
			'DRAFT',
			'ACTIVE',
			'INACTIVE',
			'EXPIRED'
		]);
		expect(schemas.get('validate_coupon')?.required).toEqual(['code']);
		expect(schemas.get('get_gift_card_balance')?.required).toEqual(['code']);
	});

	it('converts the input schemas of the stock group once it is switched on', () => {
		const saved = { ...process.env };
		process.env.GAUZY_MCP_TOOLS_STOCK = 'true';
		const { server, tools } = createCapturingServer();
		try {
			registerAllMcpTools(server);
		} finally {
			process.env = saved;
		}
		const names = TOOLS_REGISTRY.stock;
		const stock = tools.filter((tool) => names.includes(tool.name));
		const schemaOf = (tool: CapturedTool) => z.toJSONSchema(tool.inputSchema ?? z.object({}), { io: 'input' });
		const schemas = new Map(stock.map((tool) => [tool.name, schemaOf(tool) as StockSchema]));
		const inputs = [...schemas.values()].flatMap((schema) => Object.keys(schema.properties ?? {}));

		expect([...schemas.keys()]).toEqual(names);
		expect(inputs).not.toContain('tenantId');
		expect(inputs).not.toContain('organizationId');
		expect(schemas.get('get_stock_availability')?.required).toBeUndefined();
		expect(schemas.get('get_stock_availability')?.properties?.warehouseId?.format).toBe('uuid');
		expect(schemas.get('get_stock_availability')?.properties?.limit?.maximum).toBe(100);
		expect(schemas.get('find_item_locations')?.required).toEqual(['variantId']);
		expect(schemas.get('list_stock_movements')?.required).toEqual(['variantId', 'warehouseId']);
		expect(schemas.get('get_stock_transfer')?.required).toEqual(['transferId']);
		expect(schemas.get('get_stock_count')?.required).toEqual(['countId']);
		expect(schemas.get('list_stock_counts')?.properties?.mode?.enum).toEqual(['FULL', 'CYCLE', 'SPOT', 'RECOUNT']);
	});

	it('converts the input schemas of the subscriptions group once it is switched on', () => {
		const switched = process.env.GAUZY_MCP_TOOLS_SUBSCRIPTIONS;
		process.env.GAUZY_MCP_TOOLS_SUBSCRIPTIONS = 'true';
		const { server, tools } = createCapturingServer();
		try {
			registerAllMcpTools(server);
		} finally {
			if (switched === undefined) {
				delete process.env.GAUZY_MCP_TOOLS_SUBSCRIPTIONS;
			} else {
				process.env.GAUZY_MCP_TOOLS_SUBSCRIPTIONS = switched;
			}
		}
		const subscriptions = tools.filter((tool) => tool.name.startsWith('subscription'));
		const schemaOf = (name: string) => {
			const tool = subscriptions.find((candidate) => candidate.name === name);
			return z.toJSONSchema(tool.inputSchema ?? z.object({}), { io: 'input' }) as SubscriptionWriteSchema;
		};
		const create = schemaOf('subscriptions_create');
		const get = schemaOf('subscriptions_get');
		const run = schemaOf('subscriptions_billing_run');

		expect(subscriptions.map((tool) => tool.name).sort()).toEqual([
			'subscription_billings_list',
			'subscription_plans_list',
			'subscriptions_billing_run',
			'subscriptions_create',
			'subscriptions_get',
			'subscriptions_search'
		]);
		expect(run.required ?? []).toEqual([]);
		expect(Object.keys(run.properties ?? {}).sort()).toEqual([
			'asOf',
			'customerId',
			'idempotencyKey',
			'planId',
			'preview',
			'previewToken',
			'subscriptionIds'
		]);
		expect(run.properties?.asOf?.format).toBe('date-time');
		expect(run.properties?.planId?.format).toBe('uuid');
		expect(run.properties?.preview?.default).toBe(true);
		expect(create.required).toEqual(['planId', 'customerId']);
		expect(create.properties?.planId?.format).toBe('uuid');
		expect(create.properties?.quantity?.pattern).toBeDefined();
		expect(create.properties?.items?.items?.required).toEqual(['variantId']);
		expect(create.properties?.preview?.default).toBe(true);
		expect(get.required).toEqual(['subscriptionId']);
		expect(get.properties?.subscriptionId?.format).toBe('uuid');
	});

	it('converts the input schemas of the admin console group once it is switched on, without a tenant or a secret', () => {
		const switched = process.env.GAUZY_MCP_TOOLS_ADMIN_CONSOLE;
		process.env.GAUZY_MCP_TOOLS_ADMIN_CONSOLE = 'true';
		const { server, tools } = createCapturingServer();
		try {
			registerAllMcpTools(server);
		} finally {
			if (switched === undefined) {
				delete process.env.GAUZY_MCP_TOOLS_ADMIN_CONSOLE;
			} else {
				process.env.GAUZY_MCP_TOOLS_ADMIN_CONSOLE = switched;
			}
		}
		const consoleTools = tools.filter((tool) => tool.name.startsWith('admin_'));
		const schemaOf = (name: string) => {
			const tool = consoleTools.find((candidate) => candidate.name === name);
			return z.toJSONSchema(tool.inputSchema ?? z.object({}), { io: 'input' }) as ConsoleSchema;
		};
		const inputs = consoleTools.flatMap((tool) => Object.keys(schemaOf(tool.name).properties ?? {}));
		const runs = schemaOf('admin_job_runs');
		const control = schemaOf('admin_job_control');
		const discard = schemaOf('admin_dead_letter_discard');
		const settings = schemaOf('admin_installation_settings_update');

		expect(consoleTools.map((tool) => tool.name).sort()).toEqual([
			'admin_dead_letter_discard',
			'admin_dead_letter_get',
			'admin_dead_letter_replay',
			'admin_dead_letters',
			'admin_deployment_switches',
			'admin_installation_settings',
			'admin_installation_settings_update',
			'admin_job_control',
			'admin_job_get',
			'admin_job_run_now',
			'admin_job_runs',
			'admin_jobs_list',
			'admin_plugins',
			'admin_queues',
			'admin_settings_hub',
			'admin_workers'
		]);
		expect(inputs).not.toContain('tenantId');
		expect(inputs).not.toContain('organizationId');
		expect(runs.required).toEqual(['jobId']);
		expect(runs.properties?.jobId?.maxLength).toBe(128);
		expect(runs.properties?.startedAfter?.format).toBe('date-time');
		expect(runs.properties?.status?.enum).toContain('SKIPPED_PAUSED');
		expect(control.required).toEqual(['jobId', 'reason', 'version']);
		expect(control.properties?.preview?.default).toBe(true);
		expect(discard.required).toEqual(['deadLetterIds', 'reason']);
		expect(discard.properties?.deadLetterIds?.maxItems).toBe(100);
		expect(discard.properties?.deadLetterIds?.items?.format).toBe('uuid');
		expect(Object.keys(settings.properties ?? {}).sort()).toEqual([
			'idempotencyKey',
			'jitsuEnabled',
			'jitsuHost',
			'posthogEnabled',
			'posthogFlushInterval',
			'posthogHost',
			'preview',
			'previewToken',
			'sentryEnabled'
		]);
		expect(settings.properties?.posthogHost?.format).toBe('uri');
	});

	it('converts get_working_employees_count forRange schema (ISO datetime, not Date)', () => {
		const { server, tools } = createCapturingServer();
		registerEmployeeTools(server);

		const countTool = tools.find((t) => t.name === 'get_working_employees_count');
		expect(countTool?.inputSchema).toBeDefined();

		const jsonSchema = z.toJSONSchema(countTool!.inputSchema!, { io: 'input' }) as ForRangeDateFields;
		expectForRangeIsoDateTime(jsonSchema);

		const offsetRange = {
			forRange: {
				startDate: '2026-01-01T00:00:00+05:30',
				endDate: '2026-01-31T23:59:59+05:30'
			}
		};
		expect(countTool!.inputSchema!.safeParse(offsetRange).success).toBe(true);

		const listTool = tools.find((t) => t.name === 'get_working_employees');
		expect(listTool?.inputSchema!.safeParse(offsetRange).success).toBe(true);
	});

	it('converts the tax_determine schema: decimals as strings, the side of the document as an enum', () => {
		const { server, tools } = createCapturingServer();
		registerTaxTools(server);

		const inputSchema = tools[0]?.inputSchema ?? z.never();
		const schema = z.toJSONSchema(inputSchema, { io: 'input' }) as TaxDetermineSchema;

		expect(tools.map((tool) => tool.name)).toEqual(['tax_determine']);
		expect(schema.required ?? []).toEqual([]);
		expect(schema.properties?.amount?.type).toBe('string');
		expect(schema.properties?.amount?.pattern).toBeDefined();
		expect(schema.properties?.documentDirection?.enum).toEqual(['SALE', 'PURCHASE']);
		expect(inputSchema.safeParse({ amount: 100, currency: 'EUR' }).success).toBe(false);
		expect(inputSchema.safeParse({ countryCode: 'DEU' }).success).toBe(false);
		expect(inputSchema.safeParse({ amount: '100.00', currency: 'EUR', countryCode: 'DE' }).success).toBe(true);
	});

	it('lists tools through the production MCP initialize → tools/list protocol path', async () => {
		const { server } = createMcpServer();
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

		await server.connect(serverTransport);
		await clientTransport.start();

		try {
			const initializeWait = waitForJsonRpcResponse(clientTransport, 1);
			await clientTransport.send({
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params: {
					protocolVersion: '2025-06-18',
					capabilities: {},
					clientInfo: { name: 'schema-repro', version: '1' }
				}
			});
			const initializeResponse = await initializeWait;
			expect(initializeResponse.error).toBeUndefined();

			await clientTransport.send({
				jsonrpc: '2.0',
				method: 'notifications/initialized'
			});

			const listWait = waitForJsonRpcResponse(clientTransport, 2);
			await clientTransport.send({
				jsonrpc: '2.0',
				id: 2,
				method: 'tools/list',
				params: {}
			});
			const listResponse = await listWait;

			expect(listResponse.error).toBeUndefined();
			expect(listResponse.result?.tools?.length ?? 0).toBeGreaterThanOrEqual(MIN_REGISTERED_TOOLS);

			const toolNames = (listResponse.result?.tools ?? []).map((tool) => tool.name);
			expect(new Set(toolNames).size).toBe(toolNames.length);

			const countTool = (listResponse.result?.tools ?? []).find(
				(tool) => tool.name === 'get_working_employees_count'
			);
			expect(countTool).toBeDefined();
			expectForRangeIsoDateTime(countTool?.inputSchema);
		} finally {
			await clientTransport.close();
			await server.close();
		}
	});
});
