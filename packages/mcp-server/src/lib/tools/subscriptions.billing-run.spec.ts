/**
 * `subscriptions_billing_run` charges customers, and the billing run route has no dry run: its preview is read from
 * the subscription routes only (the due subscriptions, their plans, their next billings) and writes nothing. It shows
 * per subscription the cycle the run would bill, or why it would bill none, selected as the run selects them. Only
 * `preview: false` with an idempotency key runs the billing, with the route's own body and nothing else.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Logger } from '@nestjs/common';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { registerSubscriptionTools } from './subscriptions';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const PRO = '00000000-0000-4000-8000-000000000010';
const BASIC = '00000000-0000-4000-8000-000000000011';
const RETIRED = '00000000-0000-4000-8000-000000000012';
const DOLLAR = '00000000-0000-4000-8000-000000000013';
const CUSTOMER = '00000000-0000-4000-8000-000000000030';
const PAYMENT_METHOD = '00000000-0000-4000-8000-000000000070';

const AS_OF = '2026-12-01T00:00:00.000Z';

/** The order the preview reads every list in: by id, so the rows a page reads again show whether the list moved. */
const BY_ID = { id: 'ASC' };

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };
type Row = Record<string, unknown> & { id: string; status: string };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** A subscription id that tells the case it stands for: `...0000a1` and so on. */
const subscriptionId = (suffix: string) => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`;

const plans: Record<string, Record<string, unknown>> = {
	[PRO]: { id: PRO, code: 'PRO-MONTHLY', setupFee: '25.000000', maxBillingCycles: null },
	[BASIC]: { id: BASIC, code: 'BASIC-MONTHLY', setupFee: null, maxBillingCycles: 12 },
	[RETIRED]: { id: RETIRED, code: 'LEGACY-MONTHLY', isActive: false, setupFee: '99.000000', maxBillingCycles: null },
	[DOLLAR]: { id: DOLLAR, code: 'PRO-USD', currency: 'USD', setupFee: '30.000000', maxBillingCycles: null }
};

function row(suffix: string, fields: Record<string, unknown>): Row {
	return {
		id: subscriptionId(suffix),
		planId: PRO,
		customerId: CUSTOMER,
		status: 'ACTIVE',
		billingCycleCount: 3,
		nextBillingAt: null,
		pausedUntil: null,
		currentPeriodEnd: null,
		paymentAccountHolderId: null,
		paymentMethodTokenId: PAYMENT_METHOD,
		metadata: {},
		...fields
	};
}

/** The next billing the route answers for a subscription due at `periodStart`: one month of Acme Pro. */
function upcoming(id: string, periodStart: string, nextBillingAt: string = periodStart) {
	return {
		subscriptionId: id,
		amount: '98.000000',
		currency: 'EUR',
		periodStart,
		periodEnd: '2026-12-30T00:00:00.000Z',
		nextBillingAt
	};
}

/** A refusal as the HTTP client throws it: the request it sent, with the caller's token, and the API's answer. */
function refusalOf(status: number, message: string): Error {
	return Object.assign(new Error(`Request failed with status code ${status}`), {
		config: { headers: { Authorization: 'Bearer marie-secret-token' } },
		response: { status, data: { message } }
	});
}

/** The cycle of a subscription invoiced and not paid yet; `holds` when its payment is what moves the calendar on. */
function invoicedCycle(subscription: Row, holds: boolean): Row {
	const metadata: Record<string, unknown> = {};
	if (holds) {
		metadata['calendarDeferred'] = true;
	}
	return {
		id: `cycle-${subscription.id}`,
		subscriptionId: subscription.id,
		status: 'INVOICED',
		periodStart: subscription.nextBillingAt,
		metadata
	};
}

interface Bench {
	rows: Row[];
	invoiced: Row[];
	upcoming: Record<string, unknown>;
}

/** A write no spec expects: refused, so it never reaches the HTTP client while the spec reports the call. */
const unexpectedWrite = () => Promise.reject(new Error('An unexpected write reached the API client'));

/** Connects the client to the server over an in-memory link; both are the caller's to close, connected or not. */
async function connect(server: McpServer, client: Client): Promise<void> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
}

describe('subscriptions_billing_run', () => {
	let server: McpServer;
	let client: Client;
	let bench: Bench;
	let get: jest.SpyInstance;
	let post: jest.SpyInstance;
	let otherWrites: jest.SpyInstance[];

	const call = async (args: Record<string, unknown>) =>
		(await client.callTool({ name: 'subscriptions_billing_run', arguments: args })) as CallAnswer;

	/**
	 * One page of the rows of a status, as a list route answers it, in id order when asked for it: copies of the rows,
	 * so a row changed after the page was answered stays in it as it was read.
	 */
	function listPage(
		rows: Row[],
		params: { where: { status: string }; take: number; skip: number; order?: { id?: string } }
	) {
		const matching = rows.filter((candidate) => candidate.status === params.where.status);
		if (params.order?.id === 'ASC') {
			matching.sort((left, right) => left.id.localeCompare(right.id));
		}
		const items = matching
			.slice(params.skip, params.skip + params.take)
			.map((candidate) => structuredClone(candidate));
		return { items, total: matching.length };
	}

	function upcomingAnswer(path: string): unknown {
		const id = path.split('/')[3];
		const answer = bench.upcoming[id];
		if (answer instanceof Error) {
			throw answer;
		}
		return answer ?? '';
	}

	async function answerFor(path: string, config?: { params?: unknown }): Promise<unknown> {
		if (path === '/api/subscriptions') {
			return listPage(bench.rows, config.params as never);
		}
		if (path === '/api/subscription-billings') {
			return listPage(bench.invoiced, config.params as never);
		}
		if (path.endsWith('/upcoming-billing')) {
			return upcomingAnswer(path);
		}
		if (path.startsWith('/api/subscription-plans/')) {
			return plans[path.split('/')[3]];
		}
		throw new Error(`No answer for ${path}`);
	}

	const pathsRead = () => get.mock.calls.map(([path]) => path as string);

	beforeEach(async () => {
		// Each spec starts with none of the last one's resources, so a setup that fails tears down only its own.
		server = undefined;
		client = undefined;
		otherWrites = [];
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		// The current time: the instant the runs of these specs are made as of, unless a spec moves it.
		jest.spyOn(Date, 'now').mockReturnValue(Date.parse(AS_OF));
		bench = { rows: [], invoiced: [], upcoming: {} };
		get = jest.spyOn(apiClient, 'get').mockImplementation(answerFor as never);
		post = jest.spyOn(apiClient, 'post').mockResolvedValue({ examined: 1, billed: 1, failed: 0 } as never);
		otherWrites = [
			jest.spyOn(apiClient, 'put').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedWrite)
		];
		server = new McpServer({ name: 'subscription-run-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		registerSubscriptionTools(server);
		client = new Client({ name: 'Acme assistant', version: '0.0.0' });
		await connect(server, client);
	});

	afterEach(async () => {
		try {
			for (const write of otherWrites) {
				expect(write).not.toHaveBeenCalled();
			}
		} finally {
			try {
				await Promise.allSettled([client?.close(), server?.close()]);
			} finally {
				// Every spy is restored, even when a close or the setup failed.
				jest.restoreAllMocks();
			}
		}
	});

	it('is listed with preview true by default, takes only the instant, and declares the run route', async () => {
		const tool = (await client.listTools()).tools.find((listed) => listed.name === 'subscriptions_billing_run');
		const properties = tool.inputSchema.properties as Record<string, { default?: unknown }>;

		expect(properties['preview'].default).toBe(true);
		expect(Object.keys(properties).sort()).toEqual(['asOf', 'idempotencyKey', 'preview', 'previewToken']);
		expect(tool.annotations).toEqual(TOOL_HINTS.destructive);
		expect(declaredToolMetadata('subscriptions_billing_run')).toEqual({
			group: 'subscriptions',
			feature: 'FEATURE_SUBSCRIPTION',
			permissions: ['SUBSCRIPTIONS_BILL', 'SUBSCRIPTIONS_VIEW'],
			route: { method: 'POST', path: '/api/subscriptions/billing-run' },
			reads: [
				{ method: 'GET', path: '/api/subscriptions' },
				{ method: 'GET', path: '/api/subscription-billings' },
				{ method: 'GET', path: '/api/subscription-plans/:id' },
				{ method: 'GET', path: '/api/subscriptions/:id/upcoming-billing' }
			],
			writes: true,
			preview: 'domain',
			derivedEffects: true,
			legacy: false
		});
	});

	it('previews the cycles the run would bill, oldest first, as the run selects them, and writes nothing', async () => {
		const renewal = row('a1', { nextBillingAt: '2026-11-30T00:00:00.000Z' });
		const firstCycle = row('a2', {
			nextBillingAt: '2026-11-29T00:00:00.000Z',
			billingCycleCount: 0,
			metadata: { pendingCredit: { amount: '10.000000', currency: 'EUR' } }
		});
		const notYetDue = row('a3', { nextBillingAt: '2026-12-15T00:00:00.000Z' });
		const pauseOver = row('a4', {
			status: 'PAUSED',
			pausedUntil: '2026-11-28T00:00:00.000Z',
			currentPeriodEnd: '2026-12-05T00:00:00.000Z'
		});
		const neverActivated = row('a5', { status: 'PENDING', nextBillingAt: '2026-11-01T00:00:00.000Z' });
		const trialOver = row('a6', {
			status: 'PENDING',
			nextBillingAt: '2026-11-30T12:00:00.000Z',
			billingCycleCount: 0,
			metadata: { trialEndsAt: '2026-11-30T12:00:00.000Z', chargedSetupFeePlanIds: [PRO] }
		});
		bench.rows = [renewal, firstCycle, notYetDue, pauseOver, neverActivated, trialOver];
		bench.upcoming = {
			[renewal.id]: upcoming(renewal.id, '2026-11-30T00:00:00.000Z'),
			[firstCycle.id]: upcoming(firstCycle.id, '2026-11-29T00:00:00.000Z'),
			[pauseOver.id]: upcoming(pauseOver.id, '2026-12-05T00:00:00.000Z'),
			[trialOver.id]: upcoming(trialOver.id, '2026-11-30T12:00:00.000Z')
		};

		const answer = await call({ asOf: AS_OF });
		const { effects, warnings } = parsed(answer);

		expect(answer.isError).toBeFalsy();
		expect(parsed(answer).preview).toBe(true);
		expect(effects.asOf).toBe(AS_OF);
		expect(effects.due).toBe(4);
		expect(effects.notBilled).toEqual([]);
		expect(effects.billed.map((cycle: { subscriptionId: string }) => cycle.subscriptionId)).toEqual([
			pauseOver.id,
			firstCycle.id,
			renewal.id,
			trialOver.id
		]);
		expect(effects.billed[1]).toEqual({
			subscriptionId: firstCycle.id,
			customerId: CUSTOMER,
			planId: PRO,
			plan: 'PRO-MONTHLY',
			status: 'ACTIVE',
			amount: '98.000000',
			currency: 'EUR',
			periodStart: '2026-11-29T00:00:00.000Z',
			periodEnd: '2026-12-30T00:00:00.000Z',
			setupFee: '25.000000',
			carriedCredit: '10.000000',
			scheduledPlanChange: false,
			ifChangeRefused: null
		});
		expect(effects.billed[2]).toEqual(expect.objectContaining({ setupFee: null, carriedCredit: null }));
		expect(effects.billed[3]).toEqual(expect.objectContaining({ status: 'PENDING', setupFee: null }));
		expect(warnings).toEqual([
			'Each billed cycle raises an order for its amount, with the setup fee and less the carried credit shown, and charges it to the payment method remembered for the subscription. This preview does not check that the method can still be charged: one that cannot fails the cycle instead, a step of its dunning.',
			'Before billing, the run also settles the plan changes of the organization left unfinished, which this preview does not show.'
		]);
		expect(pathsRead().filter((path) => path.endsWith('/upcoming-billing'))).toHaveLength(4);
		expect(pathsRead().filter((path) => path === `/api/subscription-plans/${PRO}`)).toHaveLength(1);
		expect(post).not.toHaveBeenCalled();
	});

	it('says why the run bills nothing for a due subscription: cancelled, expired, invoiced, retrying, failing', async () => {
		const cancelled = row('b1', {
			nextBillingAt: '2026-11-30T00:00:00.000Z',
			currentPeriodEnd: '2026-11-30T00:00:00.000Z',
			metadata: { cancelAtPeriodEnd: true }
		});
		const atLimit = row('b2', { planId: BASIC, billingCycleCount: 12, nextBillingAt: '2026-11-30T01:00:00.000Z' });
		const invoiced = row('b3', { nextBillingAt: '2026-11-30T02:00:00.000Z' });
		const retrying = row('b4', { nextBillingAt: '2026-11-30T03:00:00.000Z' });
		const noLines = row('b5', { nextBillingAt: '2026-11-30T04:00:00.000Z' });
		bench.rows = [cancelled, atLimit, invoiced, retrying, noLines];
		bench.upcoming = {
			[retrying.id]: upcoming(retrying.id, '2026-11-30T03:00:00.000Z', '2026-12-03T00:00:00.000Z'),
			[noLines.id]: refusalOf(400, 'SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines.')
		};

		const answer = await call({ asOf: AS_OF });
		const { effects, warnings } = parsed(answer);

		expect(effects.billed).toEqual([]);
		expect(effects.notBilled).toEqual([
			{
				subscriptionId: cancelled.id,
				customerId: CUSTOMER,
				outcome: 'CANCELED',
				reason: 'The run cancels it: it ends with the period it was cancelled at, now over.'
			},
			{
				subscriptionId: atLimit.id,
				customerId: CUSTOMER,
				outcome: 'EXPIRED',
				reason: 'The run expires it: its plan bills at most 12 cycles.'
			},
			{
				subscriptionId: invoiced.id,
				customerId: CUSTOMER,
				outcome: 'NOTHING_DUE',
				reason: 'Its period is already invoiced or paid: the run bills nothing.'
			},
			{
				subscriptionId: retrying.id,
				customerId: CUSTOMER,
				outcome: 'RETRY_LATER',
				reason: 'A failed charge of its period is retried at 2026-12-03T00:00:00.000Z: the run bills nothing before.'
			},
			expect.objectContaining({ subscriptionId: noLines.id, outcome: 'FAILS' })
		]);
		expect(effects.notBilled[4].reason).toContain('SUBSCRIPTION_ITEMS_REQUIRED');
		expect(effects.notBilled[4].reason).not.toContain('marie-secret-token');
		expect(warnings).toEqual([
			'Before billing, the run also settles the plan changes of the organization left unfinished, which this preview does not show.'
		]);
		expect(pathsRead()).not.toContain(`/api/subscriptions/${cancelled.id}/upcoming-billing`);
		expect(pathsRead()).not.toContain(`/api/subscriptions/${atLimit.id}/upcoming-billing`);
		expect(post).not.toHaveBeenCalled();
	});

	it('shows the failed charge of a due subscription that remembers no payer, and bills one that remembers either', async () => {
		const noPayer = row('n1', { nextBillingAt: '2026-11-30T00:00:00.000Z', paymentMethodTokenId: null });
		const holderOnly = row('n2', {
			nextBillingAt: '2026-11-30T01:00:00.000Z',
			paymentMethodTokenId: null,
			paymentAccountHolderId: '00000000-0000-4000-8000-000000000071'
		});
		bench.rows = [noPayer, holderOnly];
		bench.upcoming = {
			[noPayer.id]: upcoming(noPayer.id, '2026-11-30T00:00:00.000Z'),
			[holderOnly.id]: upcoming(holderOnly.id, '2026-11-30T01:00:00.000Z')
		};

		const { effects, warnings } = parsed(await call({ asOf: AS_OF }));

		expect(effects.notBilled).toEqual([
			{
				subscriptionId: noPayer.id,
				customerId: CUSTOMER,
				outcome: 'FAILS',
				reason:
					'No payment method is remembered for it: the run records a failed charge of its cycle ' +
					'(SUBSCRIPTION_PAYMENT_METHOD_MISSING), a step of its dunning, and raises no order.'
			}
		]);
		expect(effects.billed.map((cycle: { subscriptionId: string }) => cycle.subscriptionId)).toEqual([
			holderOnly.id
		]);
		expect(warnings[0]).toContain('This preview does not check that the method can still be charged');
		expect(post).not.toHaveBeenCalled();
	});

	it("reads every page of the caller's organization, and takes one pass of the due subscriptions", async () => {
		const due = Array.from({ length: 250 }, (_, index) => {
			const day = String(1 + (index % 28)).padStart(2, '0');
			return row(`c${index}`, { nextBillingAt: `2026-11-${day}T00:00:00.000Z` });
		});
		bench.rows = due;
		bench.upcoming = Object.fromEntries(
			due.map((subscription) => [subscription.id, upcoming(subscription.id, String(subscription.nextBillingAt))])
		);

		const answer = await call({ asOf: AS_OF });
		const { effects, warnings } = parsed(answer);
		const activePages = get.mock.calls
			.filter(([path, config]) => path === '/api/subscriptions' && config.params.where.status === 'ACTIVE')
			.map(([, config]) => config.params);

		expect(activePages).toEqual([
			{
				where: { organizationId: ORGANIZATION, tenantId: TENANT, status: 'ACTIVE' },
				take: 100,
				skip: 0,
				order: BY_ID
			},
			{
				where: { organizationId: ORGANIZATION, tenantId: TENANT, status: 'ACTIVE' },
				take: 100,
				skip: 90,
				order: BY_ID
			},
			{
				where: { organizationId: ORGANIZATION, tenantId: TENANT, status: 'ACTIVE' },
				take: 100,
				skip: 180,
				order: BY_ID
			}
		]);
		expect(effects.due).toBe(250);
		expect(effects.billed).toHaveLength(200);
		expect(effects.billed[0].periodStart).toBe('2026-11-01T00:00:00.000Z');
		expect(warnings[0]).toBe('250 subscriptions are due: one run takes the 200 due first, a later run the rest.');
		expect(post).not.toHaveBeenCalled();
	});

	it('gives no place in the pass to a subscription cancelled after the first page, and takes the 201st due', async () => {
		const due = Array.from({ length: 201 }, (_, index) => {
			const minute = String(index % 60).padStart(2, '0');
			const hour = String(Math.floor(index / 60)).padStart(2, '0');
			return row(`w${String(index).padStart(3, '0')}`, { nextBillingAt: `2026-11-30T${hour}:${minute}:00.000Z` });
		});
		bench.rows = [...due];
		bench.upcoming = Object.fromEntries(
			due.map((subscription) => [subscription.id, upcoming(subscription.id, String(subscription.nextBillingAt))])
		);
		let activePagesRead = 0;
		get.mockImplementation(async (path: string, config?: { params?: { where?: { status?: string } } }) => {
			const answer = await answerFor(path, config);
			const activePage = path === '/api/subscriptions' && config?.params?.where?.status === 'ACTIVE';
			if (activePage) {
				activePagesRead += 1;
			}
			if (activePage && activePagesRead === 1) {
				// The oldest due is cancelled once the first page holds it as ACTIVE: the route no longer takes it.
				due[0].status = 'CANCELED';
				delete bench.upcoming[due[0].id];
			}
			return answer;
		});

		const { effects, warnings } = parsed(await call({ asOf: AS_OF }));
		const billed = effects.billed.map((cycle: { subscriptionId: string }) => cycle.subscriptionId);

		expect(effects.due).toBe(200);
		expect(billed).toEqual(due.slice(1).map((subscription) => subscription.id));
		expect(effects.notBilled).toEqual([]);
		expect(warnings.some((warning: string) => warning.includes('subscriptions are due'))).toBe(false);
		expect(post).not.toHaveBeenCalled();
	});

	it('reads the list again when a subscription joins it before a page read, and shows the run that bills it', async () => {
		const due = Array.from({ length: 100 }, (_, index) =>
			row(`k${String(index + 1).padStart(3, '0')}`, { nextBillingAt: '2026-11-30T00:00:00.000Z' })
		);
		const activatedMeanwhile = row('k000', { status: 'PENDING', nextBillingAt: '2026-11-29T00:00:00.000Z' });
		bench.rows = [activatedMeanwhile, ...due];
		bench.upcoming = Object.fromEntries(
			[activatedMeanwhile, ...due].map((subscription) => [
				subscription.id,
				upcoming(subscription.id, String(subscription.nextBillingAt))
			])
		);
		let activePagesRead = 0;
		get.mockImplementation(async (path: string, config?: { params?: { where?: { status?: string } } }) => {
			const answer = await answerFor(path, config);
			const activePage = path === '/api/subscriptions' && config?.params?.where?.status === 'ACTIVE';
			if (activePage) {
				activePagesRead += 1;
			}
			if (activePage && activePagesRead === 1) {
				activatedMeanwhile.status = 'ACTIVE';
			}
			return answer;
		});

		const { effects } = parsed(await call({ asOf: AS_OF }));
		const billed = effects.billed.map((cycle: { subscriptionId: string }) => cycle.subscriptionId);

		expect(billed[0]).toBe(activatedMeanwhile.id);
		expect(billed).toHaveLength(101);
		expect(post).not.toHaveBeenCalled();
	});

	it('reads the due subscriptions again from the start when more left the list than a page reads again', async () => {
		const due = Array.from({ length: 101 }, (_, index) =>
			row(`x${String(index).padStart(3, '0')}`, { nextBillingAt: '2026-11-30T00:00:00.000Z' })
		);
		bench.rows = [...due];
		bench.upcoming = Object.fromEntries(
			due.map((subscription) => [subscription.id, upcoming(subscription.id, '2026-11-30T00:00:00.000Z')])
		);
		let activePagesRead = 0;
		get.mockImplementation(async (path: string, config?: { params?: { where?: { status?: string } } }) => {
			const answer = await answerFor(path, config);
			const activePage = path === '/api/subscriptions' && config?.params?.where?.status === 'ACTIVE';
			if (activePage) {
				activePagesRead += 1;
			}
			if (activePage && activePagesRead === 1) {
				due.slice(0, 20).forEach((subscription) => (subscription.status = 'CANCELED'));
			}
			return answer;
		});

		const { effects } = parsed(await call({ asOf: AS_OF }));
		const billed = effects.billed.map((cycle: { subscriptionId: string }) => cycle.subscriptionId);

		expect(billed).toEqual(due.slice(20).map((subscription) => subscription.id));
	});

	it('leaves out the subscriptions an unpaid invoice holds before it takes a pass, as the run does', async () => {
		const held = Array.from({ length: 201 }, (_, index) => {
			const day = String(1 + (index % 28)).padStart(2, '0');
			return row(`h${index}`, { nextBillingAt: `2026-11-${day}T00:00:00.000Z` });
		});
		const invoicedNotHolding = row('k1', { nextBillingAt: '2026-11-29T00:00:00.000Z' });
		const cancelling = row('k2', {
			nextBillingAt: '2026-11-29T06:00:00.000Z',
			currentPeriodEnd: '2026-11-29T06:00:00.000Z',
			metadata: { cancelAtPeriodEnd: true }
		});
		const due = row('k3', { nextBillingAt: '2026-11-30T00:00:00.000Z' });
		bench.rows = [...held, invoicedNotHolding, cancelling, due];
		bench.invoiced = [
			...held.map((subscription) => invoicedCycle(subscription, true)),
			invoicedCycle(invoicedNotHolding, false),
			invoicedCycle(cancelling, true)
		];
		bench.upcoming = { [due.id]: upcoming(due.id, '2026-11-30T00:00:00.000Z') };

		const answer = await call({ asOf: AS_OF });
		const { effects } = parsed(answer);
		const invoicePages = get.mock.calls.filter(([path]) => path === '/api/subscription-billings');

		expect(effects.due).toBe(3);
		expect(effects.billed.map((cycle: { subscriptionId: string }) => cycle.subscriptionId)).toEqual([due.id]);
		expect(effects.notBilled.map((entry: { subscriptionId: string }) => entry.subscriptionId)).toEqual([
			invoicedNotHolding.id,
			cancelling.id
		]);
		expect(invoicePages.map(([, config]) => config.params)).toEqual([
			{
				where: { organizationId: ORGANIZATION, tenantId: TENANT, status: 'INVOICED' },
				take: 100,
				skip: 0,
				order: BY_ID
			},
			{
				where: { organizationId: ORGANIZATION, tenantId: TENANT, status: 'INVOICED' },
				take: 100,
				skip: 90,
				order: BY_ID
			},
			{
				where: { organizationId: ORGANIZATION, tenantId: TENANT, status: 'INVOICED' },
				take: 100,
				skip: 180,
				order: BY_ID
			}
		]);
		expect(pathsRead()).not.toContain(`/api/subscriptions/${held[0].id}/upcoming-billing`);
		expect(post).not.toHaveBeenCalled();
	});

	it('reads a pass of paused subscriptions by the end of their pause before keeping the due ones, as the run does', async () => {
		const pausedFirst = Array.from({ length: 200 }, (_, index) => {
			const day = String(1 + (index % 27)).padStart(2, '0');
			return row(`p${index}`, {
				status: 'PAUSED',
				pausedUntil: `2026-11-${day}T00:00:00.000Z`,
				nextBillingAt: '2026-11-15T00:00:00.000Z'
			});
		});
		const pausedLast = row('p999', {
			status: 'PAUSED',
			pausedUntil: '2026-11-30T00:00:00.000Z',
			nextBillingAt: '2026-10-01T00:00:00.000Z'
		});
		bench.rows = [pausedLast, ...pausedFirst];

		const answer = await call({ asOf: AS_OF });
		const examined = parsed(answer).effects.notBilled.map(
			(entry: { subscriptionId: string }) => entry.subscriptionId
		);

		expect(parsed(answer).effects.due).toBe(201);
		expect(examined).toHaveLength(200);
		expect(examined).not.toContain(pausedLast.id);
	});

	it('previews a cycle on the plan a scheduled change moves it to, with that plan and its setup fee', async () => {
		const trialSwitching = row('m1', {
			status: 'PENDING',
			planId: BASIC,
			currency: 'EUR',
			billingCycleCount: 0,
			nextBillingAt: '2026-11-30T00:00:00.000Z',
			metadata: {
				trialEndsAt: '2026-11-30T00:00:00.000Z',
				scheduledPlanChange: { planId: PRO, effectiveAt: '2026-11-30T00:00:00.000Z' }
			}
		});
		const changeLater = row('m2', {
			planId: BASIC,
			currency: 'EUR',
			billingCycleCount: 0,
			nextBillingAt: '2026-11-30T01:00:00.000Z',
			metadata: { scheduledPlanChange: { planId: PRO, effectiveAt: '2026-12-30T00:00:00.000Z' } }
		});
		const toRetiredPlan = row('m3', {
			planId: BASIC,
			currency: 'EUR',
			billingCycleCount: 0,
			nextBillingAt: '2026-11-30T02:00:00.000Z',
			metadata: { scheduledPlanChange: { planId: RETIRED, effectiveAt: null } }
		});
		const toOtherCurrency = row('m4', {
			planId: BASIC,
			currency: 'EUR',
			billingCycleCount: 0,
			nextBillingAt: '2026-11-30T03:00:00.000Z',
			metadata: { scheduledPlanChange: { planId: DOLLAR, effectiveAt: '2026-11-30T03:00:00.000Z' } }
		});
		bench.rows = [trialSwitching, changeLater, toRetiredPlan, toOtherCurrency];
		bench.upcoming = Object.fromEntries(
			bench.rows.map((subscription) => [
				subscription.id,
				upcoming(subscription.id, String(subscription.nextBillingAt))
			])
		);

		const answer = await call({ asOf: AS_OF });
		const plansBilled = parsed(answer).effects.billed.map(
			(cycle: { planId: string; plan: string; setupFee: string | null; scheduledPlanChange: boolean }) => ({
				planId: cycle.planId,
				plan: cycle.plan,
				setupFee: cycle.setupFee,
				scheduledPlanChange: cycle.scheduledPlanChange
			})
		);

		expect(plansBilled).toEqual([
			{ planId: PRO, plan: 'PRO-MONTHLY', setupFee: '25.000000', scheduledPlanChange: true },
			{ planId: BASIC, plan: 'BASIC-MONTHLY', setupFee: null, scheduledPlanChange: false },
			{ planId: BASIC, plan: 'BASIC-MONTHLY', setupFee: null, scheduledPlanChange: false },
			{ planId: BASIC, plan: 'BASIC-MONTHLY', setupFee: null, scheduledPlanChange: false }
		]);
		expect(post).not.toHaveBeenCalled();
	});

	it('shows the current plan beside a scheduled change the routes cannot confirm, and says the run may bill it', async () => {
		const trialSwitching = row('n1', {
			status: 'PENDING',
			planId: BASIC,
			currency: 'EUR',
			billingCycleCount: 0,
			nextBillingAt: '2026-11-30T00:00:00.000Z',
			metadata: {
				trialEndsAt: '2026-11-30T00:00:00.000Z',
				scheduledPlanChange: { planId: PRO, effectiveAt: '2026-11-30T00:00:00.000Z', signature: 'signed' }
			}
		});
		const toRetiredPlan = row('n2', {
			planId: BASIC,
			currency: 'EUR',
			billingCycleCount: 0,
			nextBillingAt: '2026-11-30T01:00:00.000Z',
			metadata: { scheduledPlanChange: { planId: RETIRED, effectiveAt: null } }
		});
		bench.rows = [trialSwitching, toRetiredPlan];
		bench.upcoming = {
			[trialSwitching.id]: upcoming(trialSwitching.id, '2026-11-30T00:00:00.000Z'),
			[toRetiredPlan.id]: upcoming(toRetiredPlan.id, '2026-11-30T01:00:00.000Z')
		};

		const { effects, warnings } = parsed(await call({ asOf: AS_OF }));

		expect(effects.billed[0]).toEqual(
			expect.objectContaining({
				planId: PRO,
				setupFee: '25.000000',
				scheduledPlanChange: true,
				ifChangeRefused: { planId: BASIC, plan: 'BASIC-MONTHLY', setupFee: null }
			})
		);
		expect(effects.billed[1]).toEqual(expect.objectContaining({ planId: BASIC, ifChangeRefused: null }));
		expect(warnings).toContain(
			`Subscription ${trialSwitching.id} moves to plan PRO-MONTHLY by a scheduled change that passes what the ` +
				"routes show, but the run also refuses it when the plan's product is no longer sold, its lines cannot " +
				"be priced or the change's record does not verify, and then bills plan BASIC-MONTHLY as ifChangeRefused " +
				"shows. The amount shown is the route's own either way."
		);
		expect(warnings.filter((warning: string) => warning.includes(toRetiredPlan.id))).toEqual([]);
	});

	it('orders paused subscriptions ending their pause together by id, and warns when they straddle the pass', async () => {
		const tied = Array.from({ length: 201 }, (_, index) =>
			row(`t${String(index).padStart(3, '0')}`, { status: 'PAUSED', pausedUntil: '2026-11-20T00:00:00.000Z' })
		);
		bench.rows = [...tied].reverse();

		const answer = await call({ asOf: AS_OF });
		const { effects, warnings } = parsed(answer);
		const examined = effects.notBilled.map((entry: { subscriptionId: string }) => entry.subscriptionId);

		expect(examined).toEqual(tied.slice(0, 200).map((subscription) => subscription.id));
		expect(warnings).toContain(
			'201 paused subscriptions end their pause at 2026-11-20T00:00:00.000Z, across the cut of one pass: the run ' +
				'orders them by that instant only, so it may take others of them than the 200 this preview shows.'
		);
	});

	it('refuses a run as of an instant already past, which the next billings read as of now cannot price', async () => {
		jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-10T00:00:00.000Z'));
		const endsDecemberFifth = row('q1', {
			nextBillingAt: '2026-11-30T00:00:00.000Z',
			currentPeriodEnd: '2026-12-05T00:00:00.000Z',
			metadata: { cancelAtPeriodEnd: true }
		});
		bench.rows = [endsDecemberFifth];

		const preview = await call({ asOf: AS_OF });
		const commit = await call({ asOf: AS_OF, preview: false, idempotencyKey: 'run-2026-12-01-late' });

		expect(preview.isError).toBe(true);
		expect(preview.content[0].text).toContain('an instant already past');
		expect(preview.content[0].text).not.toContain('NOTHING_DUE');
		expect(commit.isError).toBe(true);
		expect(commit.content[0].text).toContain('an instant already past');
		expect(pathsRead().filter((path) => path.endsWith('/upcoming-billing'))).toEqual([]);
		expect(post).not.toHaveBeenCalled();
	});

	it('refuses to preview a run as of a later instant, which would bill periods before they are due', async () => {
		jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-25T00:00:00.000Z'));
		const fallsDue = row('r1', { nextBillingAt: '2026-11-28T00:00:00.000Z' });
		const endsBefore = row('r2', {
			nextBillingAt: '2026-11-29T00:00:00.000Z',
			currentPeriodEnd: '2026-11-29T00:00:00.000Z',
			metadata: { cancelAtPeriodEnd: true }
		});
		bench.rows = [fallsDue, endsBefore];
		bench.upcoming = { [fallsDue.id]: upcoming(fallsDue.id, '2026-11-28T00:00:00.000Z') };

		const answer = await call({ asOf: AS_OF });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('a run as of a later instant');
		expect(get).not.toHaveBeenCalled();
	});

	it('refuses to run, on 25 November, as of 1 December a subscription due on 28 November, and posts nothing', async () => {
		jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-25T00:00:00.000Z'));
		const dueTwentyEighth = row('u1', { nextBillingAt: '2026-11-28T00:00:00.000Z' });
		bench.rows = [dueTwentyEighth];
		bench.upcoming = { [dueTwentyEighth.id]: upcoming(dueTwentyEighth.id, '2026-11-28T00:00:00.000Z') };

		const commit = await call({ asOf: AS_OF, preview: false, idempotencyKey: 'run-2026-12-01-early' });
		const { previewToken } = parsed(await call({}));
		const now = await call({ preview: false, idempotencyKey: 'run-2026-11-25-now', previewToken });

		expect(commit.isError).toBe(true);
		expect(commit.content[0].text).toContain('a run as of a later instant');
		expect(post).toHaveBeenCalledTimes(1);
		expect(JSON.parse(JSON.stringify(post.mock.calls[0][1]))).toEqual({});
		expect(now.isError).toBeFalsy();
	});

	it('takes an instant within a minute ahead of the current time, for the clocks to differ by', async () => {
		jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-30T23:59:30.000Z'));
		const due = row('v1', { nextBillingAt: '2026-11-30T00:00:00.000Z' });
		bench.rows = [due];
		bench.upcoming = { [due.id]: upcoming(due.id, '2026-11-30T00:00:00.000Z') };

		const answer = await call({ asOf: AS_OF });

		expect(answer.isError).toBeFalsy();
		expect(parsed(answer).effects.billed.map((cycle: { subscriptionId: string }) => cycle.subscriptionId)).toEqual([
			due.id
		]);
	});

	it('refuses a run as of a later instant that takes a paused subscription, whose resume is priced as of now only', async () => {
		jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-30T23:59:30.000Z'));
		const pauseEnds = row('s1', { status: 'PAUSED', pausedUntil: '2026-11-30T23:59:45.000Z' });
		bench.rows = [pauseEnds];
		bench.upcoming = { [pauseEnds.id]: upcoming(pauseEnds.id, '2026-11-30T23:59:45.000Z') };

		const preview = await call({ asOf: AS_OF });
		const commit = await call({ asOf: AS_OF, preview: false, idempotencyKey: 'run-2026-12-01-paused' });
		const now = await call({});

		expect(preview.isError).toBe(true);
		expect(preview.content[0].text).toContain('1 paused subscription is due by asOf');
		expect(commit.isError).toBe(true);
		expect(post).not.toHaveBeenCalled();
		expect(now.isError).toBeFalsy();
	});

	it('bills nothing before the retry of a failed opening charge whose pause ended first, and says the run resumes it', async () => {
		const openingFailed = row('s3', {
			status: 'PAUSED',
			billingCycleCount: 0,
			pausedUntil: '2026-11-25T00:00:00.000Z',
			nextBillingAt: '2026-11-10T00:00:00.000Z',
			currentPeriodStart: '2026-11-10T00:00:00.000Z',
			currentPeriodEnd: '2026-12-10T00:00:00.000Z'
		});
		const resumedLater = row('s4', {
			status: 'PAUSED',
			pausedUntil: '2026-11-26T00:00:00.000Z',
			currentPeriodEnd: '2026-12-05T00:00:00.000Z'
		});
		bench.rows = [openingFailed, resumedLater];
		bench.upcoming = {
			[openingFailed.id]: upcoming(openingFailed.id, '2026-11-10T00:00:00.000Z', '2026-12-03T00:00:00.000Z'),
			[resumedLater.id]: upcoming(resumedLater.id, '2026-12-05T00:00:00.000Z')
		};

		const { effects } = parsed(await call({ asOf: AS_OF }));

		expect(effects.notBilled).toEqual([
			{
				subscriptionId: openingFailed.id,
				customerId: CUSTOMER,
				outcome: 'RETRY_LATER',
				reason:
					'Its pause is over, so the run resumes it, but a failed charge of its period is retried at ' +
					'2026-12-03T00:00:00.000Z: the run bills nothing before.'
			}
		]);
		expect(effects.billed).toEqual([
			expect.objectContaining({ subscriptionId: resumedLater.id, periodStart: '2026-12-05T00:00:00.000Z' })
		]);
	});

	it('shows no period for a resumed cycle that starts at the run, and commits it although each read moves it', async () => {
		const resumed = row('s2', {
			status: 'PAUSED',
			pausedUntil: '2026-11-20T00:00:00.000Z',
			nextBillingAt: '2026-11-15T00:00:00.000Z',
			currentPeriodStart: '2026-10-15T00:00:00.000Z',
			currentPeriodEnd: '2026-11-15T00:00:00.000Z'
		});
		bench.rows = [resumed];
		// The next billing route starts the resumed period at the instant it is asked at: a second later on each read.
		let apiClock = Date.parse(AS_OF);
		get.mockImplementation(async (path: string, config?: { params?: unknown }) => {
			if (path === `/api/subscriptions/${resumed.id}/upcoming-billing`) {
				apiClock += 1000;
				return upcoming(resumed.id, new Date(apiClock).toISOString());
			}
			return answerFor(path, config);
		});

		const preview = parsed(await call({}));
		const answer = await call({
			preview: false,
			idempotencyKey: 'run-resumed',
			previewToken: preview.previewToken
		});

		expect(preview.effects.billed).toEqual([
			expect.objectContaining({
				subscriptionId: resumed.id,
				amount: '98.000000',
				periodStart: null,
				periodEnd: null
			})
		]);
		expect(preview.warnings).toContain(
			`Subscription ${resumed.id} resumes from its pause after the period it paid for ended: its new period starts ` +
				'when the run resumes it, at the instant the run is made, so this preview shows no period for it. The ' +
				"amount shown is the route's."
		);
		expect(answer.isError).toBeFalsy();
		expect(parsed(answer).committed).toBe(true);
		expect(post).toHaveBeenCalledTimes(1);
	});

	it('runs as of now without an instant, and says so with no instant in its effects', async () => {
		const longDue = row('d1', { nextBillingAt: '2020-01-01T00:00:00.000Z' });
		const farAhead = row('d2', { nextBillingAt: '2999-01-01T00:00:00.000Z' });
		bench.rows = [longDue, farAhead];
		bench.upcoming = { [longDue.id]: upcoming(longDue.id, '2020-01-01T00:00:00.000Z') };

		const answer = await call({});

		expect(parsed(answer).effects.asOf).toBeNull();
		expect(parsed(answer).effects.due).toBe(1);
		expect(parsed(answer).effects.billed[0].subscriptionId).toBe(longDue.id);
	});

	it('commits on preview: false with the instant only, as the route takes it', async () => {
		bench.rows = [row('e1', { nextBillingAt: '2026-11-30T00:00:00.000Z' })];
		bench.upcoming = { [subscriptionId('e1')]: upcoming(subscriptionId('e1'), '2026-11-30T00:00:00.000Z') };
		const { previewToken } = parsed(await call({ asOf: AS_OF }));

		const answer = await call({ asOf: AS_OF, preview: false, idempotencyKey: 'run-2026-12-01', previewToken });
		const asOfNow = parsed(await call({}));
		const now = await call({ preview: false, idempotencyKey: 'run-now', previewToken: asOfNow.previewToken });

		expect(parsed(answer)).toEqual({
			preview: false,
			committed: true,
			result: { examined: 1, billed: 1, failed: 0 }
		});
		expect(post).toHaveBeenCalledTimes(2);
		expect(post.mock.calls[0]).toEqual(['/api/subscriptions/billing-run', { asOf: AS_OF }]);
		expect(post.mock.calls[1][0]).toBe('/api/subscriptions/billing-run');
		expect(JSON.parse(JSON.stringify(post.mock.calls[1][1]))).toEqual({});
		expect(parsed(now).committed).toBe(true);
	});

	it("answers the run's counts and outcomes, with the text of an error the route did not foresee held back", async () => {
		const logged = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const unforeseen =
			'insert into "subscription_billing" violates foreign key constraint "FK_9a8b7c" on 10.0.4.17';
		const run = {
			examined: 3,
			billed: 1,
			failed: 2,
			skipped: 0,
			results: [
				{ subscriptionId: subscriptionId('i1'), billingId: 'cycle-1', status: 'PAID', replayed: false },
				{
					subscriptionId: subscriptionId('i2'),
					status: 'FAILED',
					replayed: false,
					errorCode: 'SUBSCRIPTION_BILL_FAILED',
					message: unforeseen
				},
				{
					subscriptionId: subscriptionId('i3'),
					billingId: 'cycle-3',
					status: 'FAILED',
					replayed: false,
					errorCode: 'SUBSCRIPTION_PAYMENT_METHOD_MISSING',
					message:
						'No payment instrument is remembered for this subscription, so the cycle cannot be charged.'
				}
			]
		};
		post.mockResolvedValueOnce(run);
		const { previewToken } = parsed(await call({ asOf: AS_OF }));

		const answer = await call({
			asOf: AS_OF,
			preview: false,
			idempotencyKey: 'run-2026-12-01-mixed',
			previewToken
		});

		expect(answer.isError).toBeFalsy();
		expect(answer.content[0].text).not.toContain('FK_9a8b7c');
		expect(answer.content[0].text).not.toContain('10.0.4.17');
		expect(parsed(answer).result).toEqual({
			...run,
			results: [
				run.results[0],
				{
					...run.results[1],
					message:
						'The run could not bill this subscription, on an error it did not foresee. The MCP server logged its reason.'
				},
				run.results[2]
			]
		});
		expect(logged).toHaveBeenCalledWith(expect.stringContaining('FK_9a8b7c'));
	});

	it('runs once for a repeated key, and refuses a commit without a key', async () => {
		const { previewToken } = parsed(await call({ asOf: AS_OF }));
		const commit = { asOf: AS_OF, preview: false, idempotencyKey: 'run-2026-12-01-again', previewToken };

		await call(commit);
		await call(commit);
		const keyless = await call({ asOf: AS_OF, preview: false });

		expect(post).toHaveBeenCalledTimes(1);
		expect(keyless.isError).toBe(true);
		expect(keyless.content[0].text).toContain('needs an idempotencyKey');
	});

	it('refuses a commit once another subscription fell due since the preview, and runs nothing', async () => {
		bench.rows = [row('f1', { nextBillingAt: '2026-11-30T00:00:00.000Z' })];
		bench.upcoming = { [subscriptionId('f1')]: upcoming(subscriptionId('f1'), '2026-11-30T00:00:00.000Z') };
		const { previewToken } = parsed(await call({ asOf: AS_OF }));
		bench.rows.push(row('f2', { nextBillingAt: '2026-11-30T06:00:00.000Z' }));
		bench.upcoming[subscriptionId('f2')] = upcoming(subscriptionId('f2'), '2026-11-30T06:00:00.000Z');

		const answer = await call({
			asOf: AS_OF,
			preview: false,
			idempotencyKey: 'run-2026-12-01-stale',
			previewToken
		});

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('the effects changed since the preview');
		expect(post).not.toHaveBeenCalled();
	});

	it('reads the run again just before it is made, and refuses it once its selection changed', async () => {
		const shown = row('y1', { nextBillingAt: '2026-11-30T00:00:00.000Z' });
		const fallsDueLate = row('y2', { nextBillingAt: '2026-11-30T06:00:00.000Z' });
		bench.rows = [shown];
		bench.upcoming = {
			[shown.id]: upcoming(shown.id, '2026-11-30T00:00:00.000Z'),
			[fallsDueLate.id]: upcoming(fallsDueLate.id, '2026-11-30T06:00:00.000Z')
		};
		const { previewToken } = parsed(await call({ asOf: AS_OF }));
		let invoiceReads = 0;
		get.mockImplementation(async (path: string, config?: { params?: unknown }) => {
			if (path === '/api/subscription-billings') {
				invoiceReads += 1;
			}
			const lateInTheCommit = path === '/api/subscription-billings' && invoiceReads === 1;
			if (lateInTheCommit) {
				bench.rows.push(fallsDueLate);
			}
			return answerFor(path, config);
		});

		const answer = await call({ asOf: AS_OF, preview: false, idempotencyKey: 'run-2026-12-01-late', previewToken });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('The selection changed since the preview');
		expect(invoiceReads).toBe(2);
		expect(post).not.toHaveBeenCalled();
	});

	it('runs the selection it read again when it is the one the preview showed', async () => {
		const shown = row('z1', { nextBillingAt: '2026-11-30T00:00:00.000Z' });
		bench.rows = [shown];
		bench.upcoming = { [shown.id]: upcoming(shown.id, '2026-11-30T00:00:00.000Z') };
		const { previewToken } = parsed(await call({ asOf: AS_OF }));

		const answer = await call({ asOf: AS_OF, preview: false, idempotencyKey: 'run-2026-12-01-same', previewToken });

		expect(parsed(answer).committed).toBe(true);
		expect(post).toHaveBeenCalledTimes(1);
	});

	it('refuses a commit made without the previewToken of its preview, and runs nothing', async () => {
		bench.rows = [row('z2', { nextBillingAt: '2026-11-30T00:00:00.000Z' })];

		const answer = await call({ asOf: AS_OF, preview: false, idempotencyKey: 'run-2026-12-01-blind' });
		const now = await call({ preview: false, idempotencyKey: 'run-now-blind' });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('commit with its previewToken');
		expect(now.isError).toBe(true);
		expect(post).not.toHaveBeenCalled();
	});

	it("answers a refusal of the run route with the API's reason only, never the request or its token", async () => {
		post.mockRejectedValueOnce(refusalOf(403, 'You do not have the SUBSCRIPTIONS_BILL permission.'));
		const { previewToken } = parsed(await call({ asOf: AS_OF }));

		const answer = await call({
			asOf: AS_OF,
			preview: false,
			idempotencyKey: 'run-2026-12-01-refused',
			previewToken
		});

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not run the billing');
		expect(answer.content[0].text).toContain('SUBSCRIPTIONS_BILL');
		expect(answer.content[0].text).not.toContain('marie-secret-token');
	});

	it('fails the preview on a next billing the API could not answer, rather than reading it as a failed cycle', async () => {
		const due = row('g1', { nextBillingAt: '2026-11-30T00:00:00.000Z' });
		bench.rows = [due];
		bench.upcoming = { [due.id]: refusalOf(503, 'The service is unavailable.') };

		const answer = await call({ asOf: AS_OF });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not preview the billing run');
		expect(answer.content[0].text).not.toContain('marie-secret-token');
		expect(post).not.toHaveBeenCalled();
	});

	it('refuses an instant that is not a date and time, before any call', async () => {
		const answer = await call({ asOf: 'next monday' });

		expect(answer.isError).toBe(true);
		expect(get).not.toHaveBeenCalled();
		expect(post).not.toHaveBeenCalled();
	});
});
