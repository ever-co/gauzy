/**
 * An SDK transport (stdio) lists and calls the tools of the shared server itself. The shared server registered both
 * purchasing writes whatever the deployment's scopes, so `GAUZY_MCP_TOOLS_SCOPES=purchasing:read` still exposed them.
 * When such a transport connects, the server now first removes the tools of the groups added since that those scopes
 * do not grant; every tool of today stays.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { apiClient } from './common/api-client';
import { createMcpServer } from './mcp-server';

const PURCHASING_READS = ['purchasing_get_vendor_term', 'purchasing_list_vendor_terms', 'purchasing_order_status'];
const PURCHASING_WRITES = ['purchasing_record_receipt', 'purchasing_send_order'];

const isPurchasingTool = (name: string) => name.startsWith('purchasing_');

async function overSdkTransport<T>(use: (client: Client) => Promise<T>): Promise<T> {
	const { server } = createMcpServer();
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'grant-spec-client', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	try {
		return await use(client);
	} finally {
		await client.close();
		await server.close();
	}
}

const listedNames = (client: Client) => client.listTools().then(({ tools }) => tools.map((tool) => tool.name).sort());

describe('ExtendedMcpServer — the purchasing grant on an SDK transport', () => {
	const saved = { ...process.env };

	beforeEach(() => {
		process.env['GAUZY_MCP_TOOLS_PURCHASING'] = 'true';
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	/** The names a server lists before any transport connects: what every caller is registered. */
	async function registeredForEveryCaller(): Promise<string[]> {
		const { server } = createMcpServer();
		const names = (await server.listTools()).map((tool) => tool.name);
		return names.sort();
	}

	it('lists the purchasing reads only, and no purchasing write, under purchasing:read', async () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'purchasing:read';
		const registered = await registeredForEveryCaller();

		const listed = await overSdkTransport(listedNames);

		expect(registered.filter(isPurchasingTool)).toEqual([...PURCHASING_READS, ...PURCHASING_WRITES].sort());
		expect(listed.filter(isPurchasingTool)).toEqual(PURCHASING_READS);
		expect(listed.filter((name) => !isPurchasingTool(name))).toEqual(
			registered.filter((name) => !isPurchasingTool(name))
		);
	});

	it('answers a call of a purchasing write as not found under purchasing:read', async () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'purchasing:read';

		const answer = await overSdkTransport((client) =>
			client.callTool({ name: 'purchasing_send_order', arguments: { purchaseOrderId: 'po-1' } })
		);

		expect(answer.isError).toBe(true);
		expect(JSON.stringify(answer.content)).toContain('purchasing_send_order not found');
	});

	it('keeps every purchasing tool without a fallback list (a local server speaks for its one user)', async () => {
		const listed = await overSdkTransport(listedNames);

		expect(listed.filter(isPurchasingTool)).toEqual([...PURCHASING_READS, ...PURCHASING_WRITES].sort());
	});

	it('lists no purchasing tool under a list that names no purchasing scope, and every tool of today', async () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'chat:read';
		const registered = await registeredForEveryCaller();

		const listed = await overSdkTransport(listedNames);

		expect(listed.filter(isPurchasingTool)).toEqual([]);
		expect(listed).toEqual(registered.filter((name) => !isPurchasingTool(name)));
	});
});

/**
 * The shared server registered `tax_determine` whole and an SDK transport removed only the purchasing tools a list did
 * not grant, so `GAUZY_MCP_TOOLS_SCOPES=chat:read` still exposed it over stdio. It is now removed there as a purchasing
 * tool is; without a list, or under `tax:read`, it stays.
 */
describe('ExtendedMcpServer — the tax grant on an SDK transport', () => {
	const saved = { ...process.env };

	beforeEach(() => {
		process.env['GAUZY_MCP_TOOLS_TAX'] = 'true';
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	const callDetermine = (client: Client) => client.callTool({ name: 'tax_determine', arguments: {} });

	it('keeps tax_determine without a fallback list (a local server speaks for its one user)', async () => {
		const listed = await overSdkTransport(listedNames);

		expect(listed).toContain('tax_determine');
	});

	it('keeps tax_determine under tax:read', async () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'tax:read';

		const listed = await overSdkTransport(listedNames);

		expect(listed).toContain('tax_determine');
	});

	it('lists no tax tool and answers a call as not found under a list that names no tax scope', async () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'chat:read';

		const listed = await overSdkTransport(listedNames);
		const answer = await overSdkTransport(callDetermine);

		expect(listed).not.toContain('tax_determine');
		expect(listed).toContain('create_task');
		expect(answer.isError).toBe(true);
		expect(JSON.stringify(answer.content)).toContain('tax_determine not found');
	});

	it('lists no tax tool while the group is switched off, even under tax:write', async () => {
		delete process.env['GAUZY_MCP_TOOLS_TAX'];
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'tax:write';

		const listed = await overSdkTransport(listedNames);
		const answer = await overSdkTransport(callDetermine);

		expect(listed).not.toContain('tax_determine');
		expect(answer.isError).toBe(true);
		expect(JSON.stringify(answer.content)).toContain('tax_determine not found');
	});
});

describe('ExtendedMcpServer — the subscriptions grant on an SDK transport', () => {
	const SUBSCRIPTION_READS = [
		'subscription_billings_list',
		'subscription_plans_list',
		'subscriptions_get',
		'subscriptions_search'
	];
	const isSubscriptionTool = (name: string) => name.startsWith('subscription');
	const saved = { ...process.env };

	beforeEach(() => {
		process.env['GAUZY_MCP_TOOLS_SUBSCRIPTIONS'] = 'true';
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'subscriptions:read';
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('lists the subscription reads only under subscriptions:read', async () => {
		const listed = await overSdkTransport(listedNames);

		expect(listed.filter(isSubscriptionTool)).toEqual(SUBSCRIPTION_READS);
	});

	it('answers a call of subscriptions_create as not found under subscriptions:read, and writes nothing', async () => {
		const post = jest.spyOn(apiClient, 'post').mockResolvedValue({} as never);

		const answer = await overSdkTransport((client) =>
			client.callTool({
				name: 'subscriptions_create',
				arguments: {
					planId: '00000000-0000-4000-8000-000000000010',
					customerId: '00000000-0000-4000-8000-000000000030',
					preview: false,
					idempotencyKey: 'create-acme-1'
				}
			})
		);

		expect(answer.isError).toBe(true);
		expect(JSON.stringify(answer.content)).toContain('subscriptions_create not found');
		expect(post).not.toHaveBeenCalled();
		post.mockRestore();
	});

	it('answers a call of the billing run as not found under subscriptions:read, and runs nothing', async () => {
		const post = jest.spyOn(apiClient, 'post').mockResolvedValue({} as never);

		const answer = await overSdkTransport((client) =>
			client.callTool({
				name: 'subscriptions_billing_run',
				arguments: {
					subscriptionIds: ['00000000-0000-4000-8000-000000000020'],
					preview: false,
					idempotencyKey: 'run-acme-1'
				}
			})
		);

		expect(answer.isError).toBe(true);
		expect(JSON.stringify(answer.content)).toContain('subscriptions_billing_run not found');
		expect(post).not.toHaveBeenCalled();
		post.mockRestore();
	});
});

describe('ExtendedMcpServer — the admin console grant on an SDK transport', () => {
	const isConsoleTool = (name: string) => name.startsWith('admin_');
	const saved = { ...process.env };

	beforeEach(() => {
		process.env['GAUZY_MCP_TOOLS_ADMIN_CONSOLE'] = 'true';
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'admin-console:read';
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('lists the console reads only under admin-console:read', async () => {
		const listed = await overSdkTransport(listedNames);

		expect(listed.filter(isConsoleTool)).toEqual([
			'admin_dead_letter_get',
			'admin_dead_letters',
			'admin_deployment_switches',
			'admin_installation_settings',
			'admin_job_get',
			'admin_job_runs',
			'admin_jobs_list',
			'admin_plugins',
			'admin_queues',
			'admin_settings_hub',
			'admin_workers'
		]);
	});

	it('answers a call of a console write as not found under admin-console:read, and writes nothing', async () => {
		const post = jest.spyOn(apiClient, 'post').mockResolvedValue({} as never);
		const put = jest.spyOn(apiClient, 'put').mockResolvedValue({} as never);

		try {
			const answer = await overSdkTransport((client) =>
				client.callTool({
					name: 'admin_job_run_now',
					arguments: { jobId: 'acme.invoice-reminders', preview: false, idempotencyKey: 'run-acme-1' }
				})
			);

			expect(answer.isError).toBe(true);
			expect(JSON.stringify(answer.content)).toContain('admin_job_run_now not found');
			expect(post).not.toHaveBeenCalled();
			expect(put).not.toHaveBeenCalled();
		} finally {
			post.mockRestore();
			put.mockRestore();
		}
	});

	it('lists no console tool while the group is switched off, even under admin-console:write', async () => {
		delete process.env['GAUZY_MCP_TOOLS_ADMIN_CONSOLE'];
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'admin-console:write';

		const listed = await overSdkTransport(listedNames);

		expect(listed.filter(isConsoleTool)).toEqual([]);
	});
});
