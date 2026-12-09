/**
 * The subscription tools that read: each reads the subscription route it declares, as the signed-in user and in the
 * organization the user is signed in to, and writes nothing. A refusal answers the API's reason, never the HTTP error.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { registerSubscriptionTools } from './subscriptions';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const PLAN = '00000000-0000-4000-8000-000000000010';
const SUBSCRIPTION = '00000000-0000-4000-8000-000000000020';
const CUSTOMER = '00000000-0000-4000-8000-000000000030';

const READ_TOOLS = [
	'subscription_billings_list',
	'subscription_plans_list',
	'subscriptions_get',
	'subscriptions_search'
];

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** Marie's monthly subscription to the Acme Pro plan. */
const acmeSubscription = {
	id: SUBSCRIPTION,
	planId: PLAN,
	customerId: CUSTOMER,
	status: 'ACTIVE',
	currency: 'EUR',
	items: [{ variantId: PLAN, quantity: '1.000000', unitPrice: '49.000000' }],
	billings: []
};
const acmeUpcoming = {
	subscriptionId: SUBSCRIPTION,
	amount: '49.000000',
	currency: 'EUR',
	periodStart: '2026-12-01T00:00:00.000Z',
	periodEnd: '2027-01-01T00:00:00.000Z',
	nextBillingAt: '2026-12-01T00:00:00.000Z'
};

/** An answer of the API for each path these specs read. */
function answerFor(path: string): unknown {
	if (path === '/api/subscription-plans') {
		return { items: [{ id: PLAN, code: 'PRO-MONTHLY' }], total: 45 };
	}
	if (path === '/api/subscriptions') {
		return { items: [{ id: SUBSCRIPTION }], total: 1 };
	}
	if (path === `/api/subscriptions/${SUBSCRIPTION}`) {
		return acmeSubscription;
	}
	if (path === `/api/subscriptions/${SUBSCRIPTION}/upcoming-billing`) {
		return acmeUpcoming;
	}
	if (path === '/api/subscription-billings') {
		return { items: [{ id: 'cycle-1', status: 'PAID' }], total: 1 };
	}
	throw new Error(`No answer for ${path}`);
}

/** A refusal as the HTTP client throws it: the request it sent, with the caller's token, and the API's answer. */
function refusalOf(status: number, message: string): Error {
	return Object.assign(new Error(`Request failed with status code ${status}`), {
		config: { headers: { Authorization: 'Bearer marie-secret-token' } },
		response: { status, data: { message } }
	});
}

/** A write no spec expects: refused, so it never reaches the HTTP client while the spec reports the call. */
const unexpectedWrite = () => Promise.reject(new Error('An unexpected write reached the API client'));

/** What a spec opened before its setup ended: nothing, the server, or the server and its client. */
interface Opened {
	server?: McpServer;
	client?: Client;
}

/** Closes whatever a spec opened, then restores the mocks, whatever the closing does. */
async function closeOpened({ server, client }: Opened): Promise<void> {
	try {
		await Promise.allSettled([client?.close(), server?.close()]);
	} finally {
		jest.restoreAllMocks();
	}
}

async function connectedClient(server: McpServer): Promise<Client> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'Acme assistant', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	return client;
}

describe('the subscription tools that read', () => {
	let server: McpServer;
	let client: Client;
	let opened: Opened;
	let get: jest.SpyInstance;
	let writes: jest.SpyInstance[];

	const call = async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => answerFor(path) as never);
		writes = [
			jest.spyOn(apiClient, 'post').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'put').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedWrite)
		];
		opened = {};
		server = new McpServer({ name: 'subscription-reads-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		opened.server = server;
		registerSubscriptionTools(server);
		client = await connectedClient(server);
		opened.client = client;
	});

	afterEach(async () => {
		try {
			for (const write of writes) {
				expect(write).not.toHaveBeenCalled();
			}
		} finally {
			await closeOpened(opened);
		}
	});

	it('are listed with read-only hints and declare their subscription route, permission and feature', async () => {
		const tools = (await client.listTools()).tools.filter((tool) => READ_TOOLS.includes(tool.name));

		expect(tools.map((tool) => tool.name).sort()).toEqual(READ_TOOLS);
		expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
		expect(tools.map((tool) => tool.annotations)).toEqual(READ_TOOLS.map(() => TOOL_HINTS.readOnly));
		expect(declaredToolMetadata('subscriptions_get')).toEqual({
			group: 'subscriptions',
			feature: 'FEATURE_SUBSCRIPTION',
			permissions: ['SUBSCRIPTIONS_VIEW'],
			route: { method: 'GET', path: '/api/subscriptions/:id' },
			reads: [{ method: 'GET', path: '/api/subscriptions/:id/upcoming-billing' }],
			writes: false,
			preview: 'none',
			derivedEffects: false,
			legacy: false
		});
		expect(declaredToolMetadata('subscription_plans_list')).toEqual(
			expect.objectContaining({ route: { method: 'GET', path: '/api/subscription-plans' }, writes: false })
		);
		expect(declaredToolMetadata('subscriptions_search')).toEqual(
			expect.objectContaining({ route: { method: 'GET', path: '/api/subscriptions' }, writes: false })
		);
		expect(declaredToolMetadata('subscription_billings_list')).toEqual(
			expect.objectContaining({ route: { method: 'GET', path: '/api/subscription-billings' }, writes: false })
		);
	});

	it('take no tenant or organization: every input schema leaves them out', async () => {
		const tools = (await client.listTools()).tools.filter((tool) => READ_TOOLS.includes(tool.name));
		const inputs = tools.flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));

		expect(inputs).not.toContain('tenantId');
		expect(inputs).not.toContain('organizationId');
	});

	it("lists the plans of the caller's organization by their filters, a page at a time, with the next page", async () => {
		const answer = await call('subscription_plans_list', { isActive: true, billingPeriod: 'MONTHLY', page: 2 });

		expect(get).toHaveBeenCalledWith('/api/subscription-plans', {
			params: {
				where: {
					organizationId: ORGANIZATION,
					tenantId: TENANT,
					isActive: true,
					billingPeriod: 'MONTHLY',
					currency: undefined,
					code: undefined
				},
				take: 20,
				skip: 20
			}
		});
		expect(parsed(answer)).toEqual({
			items: [{ id: PLAN, code: 'PRO-MONTHLY' }],
			total: 45,
			page: 2,
			limit: 20,
			nextPage: 3
		});
	});

	it('answers no next page on the last page of the plans', async () => {
		const answer = await call('subscription_plans_list', { page: 3 });

		expect(parsed(answer).nextPage).toBeNull();
	});

	it('searches the subscriptions by status, plan and customer', async () => {
		const answer = await call('subscriptions_search', {
			status: 'ACTIVE',
			planId: PLAN,
			customerId: CUSTOMER,
			limit: 50
		});

		expect(get).toHaveBeenCalledWith('/api/subscriptions', {
			params: {
				where: {
					organizationId: ORGANIZATION,
					tenantId: TENANT,
					status: 'ACTIVE',
					planId: PLAN,
					customerId: CUSTOMER
				},
				take: 50,
				skip: 0
			}
		});
		expect(parsed(answer)).toEqual({
			items: [{ id: SUBSCRIPTION }],
			total: 1,
			page: 1,
			limit: 50,
			nextPage: null
		});
	});

	it('lists the billing cycles of one subscription by status', async () => {
		const answer = await call('subscription_billings_list', { subscriptionId: SUBSCRIPTION, status: 'PAID' });

		expect(get).toHaveBeenCalledWith('/api/subscription-billings', {
			params: {
				where: {
					organizationId: ORGANIZATION,
					tenantId: TENANT,
					subscriptionId: SUBSCRIPTION,
					status: 'PAID'
				},
				take: 20,
				skip: 0
			}
		});
		expect(parsed(answer).items).toEqual([{ id: 'cycle-1', status: 'PAID' }]);
	});

	it('reads one subscription with its next billing', async () => {
		const answer = await call('subscriptions_get', { subscriptionId: SUBSCRIPTION });

		expect(parsed(answer)).toEqual({
			subscription: acmeSubscription,
			upcomingBilling: acmeUpcoming,
			upcomingBillingRefusal: null
		});
		expect(get.mock.calls.map(([path]) => path)).toEqual([
			`/api/subscriptions/${SUBSCRIPTION}`,
			`/api/subscriptions/${SUBSCRIPTION}/upcoming-billing`
		]);
	});

	it('answers no next billing when the route answers an empty body', async () => {
		get.mockImplementation(async (path: string) => {
			if (path.endsWith('/upcoming-billing')) {
				return '' as never;
			}
			return answerFor(path) as never;
		});

		const answer = await call('subscriptions_get', { subscriptionId: SUBSCRIPTION });

		expect(parsed(answer).upcomingBilling).toBeNull();
		expect(parsed(answer).upcomingBillingRefusal).toBeNull();
	});

	it('answers the reason a next billing cannot be priced beside the subscription', async () => {
		get.mockImplementation(async (path: string) => {
			if (path.endsWith('/upcoming-billing')) {
				throw refusalOf(400, 'SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines.');
			}
			return answerFor(path) as never;
		});

		const answer = await call('subscriptions_get', { subscriptionId: SUBSCRIPTION });

		expect(answer.isError).toBeFalsy();
		expect(parsed(answer).subscription).toEqual(acmeSubscription);
		expect(parsed(answer).upcomingBilling).toBeNull();
		expect(parsed(answer).upcomingBillingRefusal).toContain('SUBSCRIPTION_ITEMS_REQUIRED');
	});

	it("answers a refusal with the API's reason only, never the request or its token", async () => {
		get.mockRejectedValueOnce(refusalOf(404, 'The subscription was not found.'));

		const answer = await call('subscriptions_get', { subscriptionId: SUBSCRIPTION });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not read the subscription');
		expect(answer.content[0].text).toContain('The subscription was not found.');
		expect(answer.content[0].text).not.toContain('marie-secret-token');
		expect(answer.content[0].text).not.toContain('Authorization');
	});

	it('refuses an id that is not a uuid, before any call to the API', async () => {
		const answer = await call('subscriptions_get', { subscriptionId: 'sub-42' });
		const filtered = await call('subscriptions_search', { planId: 'pro' });

		expect(answer.isError).toBe(true);
		expect(filtered.isError).toBe(true);
		expect(get).not.toHaveBeenCalled();
	});
});

describe('the teardown of the subscription read specs', () => {
	it('closes what was opened and restores the mocks when the client never connected', async () => {
		jest.spyOn(apiClient, 'get').mockResolvedValue({} as never);
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		const server = new McpServer({ name: 'never-connected', version: '0.0.0' }, { capabilities: { tools: {} } });
		const closed: string[] = [];
		server.close = async () => {
			closed.push('server');
		};

		await closeOpened({ server });

		expect(closed).toEqual(['server']);
		expect(jest.isMockFunction(apiClient.get)).toBe(false);
		expect(jest.isMockFunction(authManager.getDefaultParams)).toBe(false);
	});

	it('restores the mocks when nothing was opened', async () => {
		jest.spyOn(apiClient, 'post').mockImplementation(unexpectedWrite);

		await closeOpened({});

		expect(jest.isMockFunction(apiClient.post)).toBe(false);
	});
});
