/**
 * `subscriptions_create` answers a preview read from the plan and writes nothing, unless called with `preview: false`
 * and an idempotency key; a commit sends only the fields of the subscription route's DTO, the key as its
 * `Idempotency-Key`, and never a tenant, an organization or a line price (the route prices lines from the catalogue).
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
const CUSTOMER = '00000000-0000-4000-8000-000000000030';
const VARIANT = '00000000-0000-4000-8000-000000000040';
const ORDER = '00000000-0000-4000-8000-000000000050';
const PRODUCT = '00000000-0000-4000-8000-000000000060';
const OTHER_VARIANT = '00000000-0000-4000-8000-000000000041';

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** The Acme Pro plan: monthly, in EUR, with a 14-day trial and a setup fee. */
function proPlan(): Record<string, unknown> {
	return {
		id: PLAN,
		code: 'PRO-MONTHLY',
		name: 'Acme Pro',
		isActive: true,
		billingPeriod: 'MONTHLY',
		billingInterval: 1,
		currency: 'EUR',
		trialDays: 14,
		setupFee: '25.000000',
		maxBillingCycles: null,
		discountPercentage: '0.100000',
		productId: PRODUCT,
		variantId: VARIANT
	};
}

/** Marie puts the customer on the Pro plan, two seats, started now. */
const request = { planId: PLAN, customerId: CUSTOMER, quantity: '2', activate: true };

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

describe('subscriptions_create', () => {
	let server: McpServer;
	let client: Client;
	let opened: Opened;
	let plan: Record<string, unknown>;
	let get: jest.SpyInstance;
	let post: jest.SpyInstance;
	let otherWrites: jest.SpyInstance[];

	const call = async (args: Record<string, unknown>) =>
		(await client.callTool({ name: 'subscriptions_create', arguments: args })) as CallAnswer;

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		plan = proPlan();
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
			if (path === `/api/subscription-plans/${PLAN}`) {
				return plan as never;
			}
			throw new Error(`No answer for ${path}`);
		});
		post = jest.spyOn(apiClient, 'post').mockResolvedValue({ id: 'created' } as never);
		otherWrites = [
			jest.spyOn(apiClient, 'put').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedWrite)
		];
		opened = {};
		server = new McpServer({ name: 'subscription-create-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		opened.server = server;
		registerSubscriptionTools(server);
		client = await connectedClient(server);
		opened.client = client;
	});

	afterEach(async () => {
		try {
			for (const write of otherWrites) {
				expect(write).not.toHaveBeenCalled();
			}
		} finally {
			await closeOpened(opened);
		}
	});

	it('is listed with preview true by default and declares a domain preview over the subscription route', async () => {
		const tool = (await client.listTools()).tools.find((listed) => listed.name === 'subscriptions_create');
		const properties = tool.inputSchema.properties as Record<string, { default?: unknown }>;

		expect(properties['preview'].default).toBe(true);
		expect(tool.inputSchema.required).toEqual(['planId', 'customerId']);
		expect(Object.keys(properties)).not.toContain('tenantId');
		expect(Object.keys(properties)).not.toContain('organizationId');
		expect(tool.annotations).toEqual(TOOL_HINTS.write);
		expect(declaredToolMetadata('subscriptions_create')).toEqual({
			group: 'subscriptions',
			feature: 'FEATURE_SUBSCRIPTION',
			permissions: ['SUBSCRIPTIONS_CREATE', 'SUBSCRIPTIONS_VIEW'],
			route: { method: 'POST', path: '/api/subscriptions' },
			reads: [{ method: 'GET', path: '/api/subscription-plans/:id' }],
			writes: true,
			preview: 'domain',
			derivedEffects: true,
			legacy: false
		});
	});

	it('previews the subscription from the plan, and writes nothing', async () => {
		const answer = await call(request);

		expect(answer.isError).toBeFalsy();
		expect(parsed(answer)).toEqual({
			preview: true,
			effects: {
				subscription: {
					planId: PLAN,
					customerId: CUSTOMER,
					status: 'ACTIVE',
					currency: 'EUR',
					quantity: '2',
					trialDays: 0,
					firstBilling: 'NEXT_RUN',
					lines: [],
					linesFromPlan: true,
					originOrderId: null,
					paymentAccountHolderId: null,
					paymentMethodTokenId: null
				},
				plan: {
					id: PLAN,
					code: 'PRO-MONTHLY',
					name: 'Acme Pro',
					isActive: true,
					billingPeriod: 'MONTHLY',
					billingInterval: 1,
					currency: 'EUR',
					setupFee: '25.000000',
					discountPercentage: '0.100000',
					maxBillingCycles: null,
					productId: PRODUCT,
					variantId: VARIANT
				}
			},
			warnings: [],
			previewToken: expect.any(String)
		});
		expect(get).toHaveBeenCalledWith(`/api/subscription-plans/${PLAN}`);
		expect(post).not.toHaveBeenCalled();
	});

	it("previews a subscription in the plan's trial as pending, first billed after the trial", async () => {
		const answer = await call({ ...request, startTrial: true });
		const { subscription } = parsed(answer).effects;

		expect(subscription.status).toBe('PENDING');
		expect(subscription.trialDays).toBe(14);
		expect(subscription.firstBilling).toBe('AFTER_TRIAL');
		expect(post).not.toHaveBeenCalled();
	});

	it('previews a subscription that is not activated as pending, first billed once activated', async () => {
		const answer = await call({ planId: PLAN, customerId: CUSTOMER });
		const { subscription } = parsed(answer).effects;

		expect(subscription.status).toBe('PENDING');
		expect(subscription.quantity).toBe('1');
		expect(subscription.firstBilling).toBe('ON_ACTIVATION');
	});

	it('warns when the route would refuse the plan or the currency, of a trial the plan lacks, and of an order', async () => {
		plan = { ...proPlan(), isActive: false, trialDays: 0 };

		const answer = await call({ ...request, currency: 'USD', startTrial: true, originOrderId: ORDER });

		expect(parsed(answer).warnings).toEqual([
			'Plan PRO-MONTHLY is not active: the route will refuse a new subscription on it.',
			'Plan PRO-MONTHLY is priced in EUR and the call states USD: the route will refuse it.',
			'Plan PRO-MONTHLY has no trial: the subscription starts without one.',
			'When a subscription already exists for this order, the route answers it and creates nothing.'
		]);
		expect(parsed(answer).effects.subscription.status).toBe('ACTIVE');
		expect(post).not.toHaveBeenCalled();
	});

	it('warns that the route will refuse a plan naming no product or variant when the call names no items', async () => {
		plan = { ...proPlan(), productId: null, variantId: null };

		const withoutItems = await call(request);
		const withItems = await call({ ...request, items: [{ variantId: VARIANT, quantity: '1' }] });

		expect(parsed(withoutItems).warnings).toEqual([
			'Plan PRO-MONTHLY names no product or variant and the call names no items: the route will refuse it ' +
				'(SUBSCRIPTION_ITEMS_REQUIRED). Name the items to bill.'
		]);
		expect(parsed(withItems).warnings).toEqual([]);
		expect(post).not.toHaveBeenCalled();
	});

	it('commits on preview: false with the fields of the subscription DTO and the key as its Idempotency-Key', async () => {
		const lines = [{ variantId: VARIANT, quantity: '2', position: 0 }];
		const { previewToken } = parsed(await call({ ...request, items: lines }));

		const answer = await call({
			...request,
			items: lines,
			preview: false,
			idempotencyKey: 'acme-pro-marie-1',
			previewToken
		});

		expect(parsed(answer)).toEqual({ preview: false, committed: true, result: { id: 'created' } });
		expect(post).toHaveBeenCalledTimes(1);
		const [path, body, config] = post.mock.calls[0];
		expect(path).toBe('/api/subscriptions');
		expect(JSON.parse(JSON.stringify(body))).toEqual({
			planId: PLAN,
			customerId: CUSTOMER,
			items: lines,
			quantity: '2',
			activate: true
		});
		expect(config).toEqual({ headers: { 'Idempotency-Key': 'acme-pro-marie-1' } });
	});

	it('takes no price: a unitPrice stated on a line is neither listed, previewed nor sent to the route', async () => {
		const tool = (await client.listTools()).tools.find((listed) => listed.name === 'subscriptions_create');
		const items = tool.inputSchema.properties['items'] as { items: { properties: Record<string, unknown> } };
		const priced = [{ variantId: VARIANT, quantity: '2', unitPrice: '0.01' }];

		const preview = parsed(await call({ ...request, items: priced }));
		const answer = await call({
			...request,
			items: priced,
			preview: false,
			idempotencyKey: 'acme-pro-marie-6',
			previewToken: preview.previewToken
		});

		expect(Object.keys(items.items.properties).sort()).toEqual(['position', 'quantity', 'variantId']);
		expect(preview.effects.subscription.lines).toEqual([{ variantId: VARIANT, quantity: '2' }]);
		expect(answer.isError).toBeFalsy();
		expect(post).toHaveBeenCalledTimes(1);
		const [, body] = post.mock.calls[0];
		expect(JSON.parse(JSON.stringify(body)).items).toEqual([{ variantId: VARIANT, quantity: '2' }]);
		expect(JSON.stringify(body)).not.toContain('unitPrice');
	});

	it('answers a repeated key with the first result, creating once', async () => {
		const commit = { ...request, preview: false, idempotencyKey: 'acme-pro-marie-2' };

		const first = await call(commit);
		const again = await call(commit);

		expect(parsed(again)).toEqual(parsed(first));
		expect(post).toHaveBeenCalledTimes(1);
	});

	it('refuses a commit without an idempotency key, or with one shorter than the route takes, and writes nothing', async () => {
		const keyless = await call({ ...request, preview: false });
		const short = await call({ ...request, preview: false, idempotencyKey: 'pro-1' });

		expect(keyless.isError).toBe(true);
		expect(keyless.content[0].text).toContain('needs an idempotencyKey');
		expect(short.isError).toBe(true);
		expect(short.content[0].text).toContain('an idempotencyKey of at least 8 characters');
		expect(post).not.toHaveBeenCalled();
	});

	it('refuses a commit once the plan changed since the preview, and writes nothing', async () => {
		const { previewToken } = parsed(await call(request));
		plan = { ...proPlan(), currency: 'USD' };

		const answer = await call({ ...request, preview: false, idempotencyKey: 'acme-pro-marie-3', previewToken });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('the effects changed since the preview');
		expect(post).not.toHaveBeenCalled();
	});

	it.each([
		['its discount', { discountPercentage: '0.250000' }],
		['the variant it delivers', { variantId: OTHER_VARIANT }],
		['the product it delivers', { productId: null, variantId: null }],
		['its cycle limit', { maxBillingCycles: 6 }],
		['whether it is active', { isActive: false }]
	])('refuses a commit once %s changed since the preview, and writes nothing', async (_term, change) => {
		const { previewToken } = parsed(await call(request));
		plan = { ...proPlan(), ...change };

		const answer = await call({ ...request, preview: false, idempotencyKey: 'acme-pro-marie-5', previewToken });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('the effects changed since the preview');
		expect(post).not.toHaveBeenCalled();
	});

	it("answers a refusal of the subscription route with the API's reason only, never the request or its token", async () => {
		const refusal = Object.assign(new Error('Request failed with status code 400'), {
			config: { headers: { Authorization: 'Bearer marie-secret-token' } },
			response: { status: 400, data: { message: 'SUBSCRIPTION_PLAN_INACTIVE: the plan is not active.' } }
		});
		post.mockRejectedValueOnce(refusal);

		const answer = await call({ ...request, preview: false, idempotencyKey: 'acme-pro-marie-4' });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not create the subscription');
		expect(answer.content[0].text).toContain('SUBSCRIPTION_PLAN_INACTIVE');
		expect(answer.content[0].text).not.toContain('marie-secret-token');
	});

	it('refuses ids that are not uuids and quantities that are not exact decimals, before any call', async () => {
		const badPlan = await call({ ...request, planId: 'pro' });
		const signed = await call({ ...request, quantity: '-2' });
		const exponent = await call({ ...request, items: [{ variantId: VARIANT, quantity: '1e3' }] });

		expect(badPlan.isError).toBe(true);
		expect(signed.isError).toBe(true);
		expect(exponent.isError).toBe(true);
		expect(get).not.toHaveBeenCalled();
		expect(post).not.toHaveBeenCalled();
	});
});
