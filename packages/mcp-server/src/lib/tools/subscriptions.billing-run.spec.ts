/**
 * `subscriptions_billing_run` is a thin tool over `POST /subscriptions/billing-run` and its preview-only twin,
 * `POST /subscriptions/billing-run/preview`. Called without `preview: false` it sends one request to the route that
 * only previews, which answers what the run would do and writes nothing; an API from before that route has no route for
 * the path and answers `404`, so no preview can bill on any version, and no preview is ever sent to the run route.
 * Before every run the tool checks that the API has the preview-only route, with a request that bills nothing anywhere,
 * and sends the run only after a `200` with a preview; it never remembers the answer. A real run names the
 * subscriptions it bills (the first again as `subscriptionId`, so a route from before the list bills only that one) and
 * sends the caller's key as its `Idempotency-Key`, which makes the route record it as an operation; a call that would
 * reach the route's unrecorded pass is refused before it is sent. The text of a cycle that failed never reaches the
 * caller: its code and a sentence of the tool's own do.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Logger } from '@nestjs/common';
import { AxiosRequestConfig } from 'axios';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { registerSubscriptionTools } from './subscriptions';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const PLAN = '00000000-0000-4000-8000-000000000010';
const MONTHLY = '00000000-0000-4000-8000-000000000020';
const RESUMED = '00000000-0000-4000-8000-000000000021';
const INVOICED = '00000000-0000-4000-8000-000000000022';
const CUSTOMER = '00000000-0000-4000-8000-000000000030';
const OPERATION = '00000000-0000-4000-8000-000000000090';

const RUN_PATH = '/api/subscriptions/billing-run';
/** The route that only previews: an API from before it has no route for this path. */
const PREVIEW_PATH = '/api/subscriptions/billing-run/preview';
const AS_OF = '2026-12-01T00:00:00.000Z';

/** The instant the capability check previews at: one no subscription is due by. */
const CHECK_INSTANT = '1970-01-01T00:00:00.000Z';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** What a run is refused with when the check before it is not answered with a preview. */
const ROUTE_UNCONFIRMED = 'This API did not confirm the route that only previews a billing run';
/** What a preview is refused with on an API that has no route for it. */
const NO_PREVIEW_ROUTE = 'This API does not serve the route that only previews a billing run';

/** What a cycle threw as the route passes it on: text no caller should read. */
const DRIVER_ERROR =
	'QueryFailedError: duplicate key value violates unique constraint "subscription_billing_cycle_key" ' +
	'(host=10.0.0.5 user=gauzy password=hunter2)';
const PROVIDER_TEXT = 'Card 4242 of marie@acme.example was declined by the issuer (risk score 97)';

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

/** An answer of the route as the HTTP client receives it, before it decides whether the status is accepted. */
interface RouteAnswer {
	status: number;
	data: unknown;
}

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** The route's preview of Acme's December run: two cycles to bill, one held on its open invoice. */
function acmePreview(): Record<string, unknown> {
	return {
		preview: true,
		asOf: AS_OF,
		examined: 3,
		totals: [{ currency: 'EUR', amount: '240.000000', cycles: 2 }],
		lines: [
			{
				subscriptionId: MONTHLY,
				customerId: CUSTOMER,
				decision: 'BILL',
				planId: PLAN,
				amount: '120.000000',
				currency: 'EUR',
				periodStart: AS_OF,
				periodEnd: '2027-01-01T00:00:00.000Z',
				billingDate: AS_OF
			},
			{
				subscriptionId: RESUMED,
				customerId: CUSTOMER,
				decision: 'BILL',
				resumes: true,
				planId: PLAN,
				amount: '120.000000',
				currency: 'EUR',
				periodStart: AS_OF,
				periodEnd: '2027-01-01T00:00:00.000Z',
				billingDate: AS_OF
			},
			{
				subscriptionId: INVOICED,
				customerId: CUSTOMER,
				decision: 'HOLD',
				reason: 'SUBSCRIPTION_INVOICE_OPEN',
				message: 'The period is invoiced and waits on its payment, which moves the subscription on.'
			}
		]
	};
}

/** What the route answers once the recorded run of the two cycles has ended. */
function acmeOutcome(): Record<string, unknown> {
	return {
		examined: 2,
		billed: 2,
		failed: 0,
		skipped: 0,
		held: 0,
		refused: 0,
		refusals: [],
		results: [
			{ subscriptionId: MONTHLY, billingId: 'cycle-1', status: 'PAID', replayed: false, amount: '120.000000' },
			{ subscriptionId: RESUMED, billingId: 'cycle-2', status: 'PAID', replayed: false, amount: '120.000000' }
		],
		operationId: OPERATION
	};
}

/** How the route that only previews answers the check: `200`, the made-up subscription refused by name. */
function previewOfCheck(subscriptionId: unknown): RouteAnswer {
	return {
		status: 200,
		data: {
			preview: true,
			asOf: CHECK_INSTANT,
			examined: 1,
			totals: [],
			lines: [
				{
					subscriptionId,
					decision: 'REFUSE',
					reason: 'SUBSCRIPTION_NOT_FOUND',
					message: 'SUBSCRIPTION_NOT_FOUND: the subscription is not one of this organization.'
				}
			]
		}
	};
}

/** How an API from before the preview-only route answers its path: no route serves it, whatever the body says. */
const NO_SUCH_ROUTE = 'Cannot POST /api/subscriptions/billing-run/preview';
const legacyNotFound: RouteAnswer = {
	status: 404,
	data: { statusCode: 404, message: NO_SUCH_ROUTE }
};

/** A refusal as the HTTP client throws it: the request it sent, with the caller's token, and the API's answer. */
function refusalOf(status: number, message: unknown): Error {
	return Object.assign(new Error(`Request failed with status code ${status}`), {
		config: { headers: { Authorization: 'Bearer marie-secret-token' } },
		response: { status, data: { message } }
	});
}

/** A call no spec expects: refused, so it never reaches the HTTP client while the spec reports the call. */
const unexpectedCall = () => Promise.reject(new Error('An unexpected call reached the API client'));

/** Whether a request is the capability check: the only one the tool sends as of 1970. */
const isCheck = (body: unknown) => (body as { asOf?: unknown } | null)?.asOf === CHECK_INSTANT;

/** Whether a request's body asks for a preview. */
const asksPreview = (body: unknown) => (body as { preview?: unknown } | null)?.preview === true;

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

/** How many runs the specs have keyed: a key commits once per process, so each spec takes its own. */
let keyed = 0;

/** Marie's run of the two cycles the preview listed to bill, as of the instant it was read at, under a new key. */
function marieRun() {
	keyed += 1;
	return {
		subscriptionIds: [MONTHLY, RESUMED],
		asOf: AS_OF,
		preview: false,
		idempotencyKey: `december-run-${keyed}`
	};
}

describe('subscriptions_billing_run', () => {
	let server: McpServer;
	let client: Client;
	let opened: Opened;
	let preview: Record<string, unknown>;
	let outcome: Record<string, unknown>;
	let checkAnswer: (subscriptionId: unknown) => Promise<RouteAnswer>;
	let previewAnswer: () => Promise<unknown>;
	let runAnswer: (config?: AxiosRequestConfig) => Promise<unknown>;
	let run: ReturnType<typeof marieRun>;
	let post: jest.SpyInstance;
	let warn: jest.SpyInstance;
	let otherCalls: jest.SpyInstance[];

	const call = async (args: Record<string, unknown>) =>
		(await client.callTool({ name: 'subscriptions_billing_run', arguments: args })) as CallAnswer;

	/** The capability checks the tool sent. */
	const checks = () => post.mock.calls.filter(([, body]) => isCheck(body));
	/** The previews and runs the tool sent, the checks left out. */
	const sent = () => post.mock.calls.filter(([, body]) => !isCheck(body));
	/** Their bodies, as JSON carries them. */
	const sentBodies = () => sent().map(([, body]) => JSON.parse(JSON.stringify(body)));
	/** Which requests were checks, in the order the tool sent them. */
	const checkOrder = () => post.mock.calls.map(([, body]) => isCheck(body));
	/** The route each request went to, in the order the tool sent them. */
	const paths = () => post.mock.calls.map(([path]) => path);

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		preview = acmePreview();
		outcome = acmeOutcome();
		checkAnswer = async (subscriptionId) => previewOfCheck(subscriptionId);
		previewAnswer = async () => preview;
		runAnswer = async () => outcome;
		run = marieRun();
		post = jest
			.spyOn(apiClient, 'post')
			.mockImplementation(async (path: string, body: unknown, config?: AxiosRequestConfig) => {
				// The API as it routes: the preview-only route answers a preview and the run route runs, whatever the body
				// says. A preview sent to the run route would be answered as a run, which is what the tool must never do.
				if (path === RUN_PATH) {
					return (await runAnswer(config)) as never;
				}
				if (path !== PREVIEW_PATH) {
					return unexpectedCall() as never;
				}
				if (isCheck(body)) {
					// As the HTTP client decides: the request's own rule for the status, or any 2xx.
					const answer = await checkAnswer((body as { subscriptionId: unknown }).subscriptionId);
					const accepts = config?.validateStatus ?? ((status: number) => status >= 200 && status < 300);
					if (!accepts(answer.status)) {
						throw refusalOf(answer.status, (answer.data as { message?: unknown } | null)?.message);
					}
					return answer.data as never;
				}
				return (await previewAnswer()) as never;
			});
		otherCalls = [
			jest.spyOn(apiClient, 'get').mockImplementation(unexpectedCall),
			jest.spyOn(apiClient, 'put').mockImplementation(unexpectedCall),
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedCall),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedCall)
		];
		opened = {};
		server = new McpServer(
			{ name: 'subscription-billing-run-spec', version: '0.0.0' },
			{ capabilities: { tools: {} } }
		);
		opened.server = server;
		registerSubscriptionTools(server);
		client = await connectedClient(server);
		opened.client = client;
	});

	afterEach(async () => {
		try {
			for (const other of otherCalls) {
				expect(other).not.toHaveBeenCalled();
			}
			// Whatever a spec did: nothing that asks for a preview reached the route that runs, every request to that
			// route carried a key, and nothing but previews went to the route that only previews.
			for (const [path, body, config] of post.mock.calls) {
				expect([RUN_PATH, PREVIEW_PATH]).toContain(path);
				expect(asksPreview(body)).toBe(path === PREVIEW_PATH);
				expect(typeof config?.headers?.['Idempotency-Key']).toBe(path === RUN_PATH ? 'string' : 'undefined');
			}
		} finally {
			await closeOpened(opened);
		}
	});

	describe('its input schema', () => {
		it('is listed with preview true by default, the selection of the route and no tenant or organization', async () => {
			const tool = (await client.listTools()).tools.find((listed) => listed.name === 'subscriptions_billing_run');
			const properties = tool.inputSchema.properties as Record<string, Record<string, unknown>>;

			expect(Object.keys(properties).sort()).toEqual([
				'asOf',
				'customerId',
				'idempotencyKey',
				'planId',
				'preview',
				'previewToken',
				'subscriptionIds'
			]);
			expect(tool.inputSchema.required ?? []).toEqual([]);
			expect(properties['preview'].default).toBe(true);
			expect(properties['asOf'].format).toBe('date-time');
			expect(properties['planId'].format).toBe('uuid');
			expect(properties['customerId'].format).toBe('uuid');
			expect(properties['subscriptionIds']).toMatchObject({
				minItems: 1,
				maxItems: 200,
				items: { format: 'uuid' }
			});
			expect(tool.annotations).toEqual(TOOL_HINTS.destructive);
			expect(tool.description).toContain('Show that preview to the person');
			expect(tool.description).toContain('idempotencyKey, which is required');
			expect(tool.description).toContain('The preview is read from a route that only previews');
			expect(tool.description).toContain('POST /subscriptions/billing-run/preview');
			expect(tool.description).toContain('Before every run the tool also checks that route');
			expect(tool.description).toContain('as a FAIL line with the code the run would record');
			expect(tool.description).toContain('it does not ask the payment provider');
			expect(tool.description).toContain('A previewToken guards the first attempt of a run');
		});

		it('declares a domain preview read from the preview-only route, over the billing run route, under SUBSCRIPTIONS_BILL', () => {
			expect(declaredToolMetadata('subscriptions_billing_run')).toEqual({
				group: 'subscriptions',
				feature: 'FEATURE_SUBSCRIPTION',
				permissions: ['SUBSCRIPTIONS_BILL'],
				route: { method: 'POST', path: RUN_PATH },
				reads: [{ method: 'POST', path: PREVIEW_PATH }],
				writes: true,
				preview: 'domain',
				derivedEffects: true,
				legacy: false
			});
		});

		it.each([
			['an empty list of subscriptions', { subscriptionIds: [] }],
			['more subscriptions than a run names', { subscriptionIds: Array.from({ length: 201 }, () => MONTHLY) }],
			['a subscription that is not a uuid', { subscriptionIds: ['monthly'] }],
			['a plan that is not a uuid', { planId: 'pro' }],
			['an instant that is not one', { asOf: 'yesterday' }]
		])('refuses %s before any call', async (_case, args) => {
			const answer = await call(args);

			expect(answer.isError).toBe(true);
			expect(post).not.toHaveBeenCalled();
		});
	});

	describe('the check before a run that the API has the route that only previews', () => {
		it('previews a made-up subscription as of 1970 on that route with no key, accepting only a 200, then sends the run', async () => {
			const answer = await call(run);

			expect(answer.isError).toBeFalsy();
			expect(post).toHaveBeenCalledTimes(2);
			const [path, body, config] = post.mock.calls[0];
			expect(path).toBe(PREVIEW_PATH);
			expect(Object.keys(body).sort()).toEqual(['asOf', 'preview', 'subscriptionId']);
			expect(body).toMatchObject({ asOf: CHECK_INSTANT, preview: true });
			expect(body.subscriptionId).toMatch(UUID_V4);
			expect([MONTHLY, RESUMED, INVOICED]).not.toContain(body.subscriptionId);
			expect(config.headers).toBeUndefined();
			expect([200, 201, 202, 204, 404].map((status) => config.validateStatus(status))).toEqual([
				true,
				false,
				false,
				false,
				false
			]);
			expect(paths()).toEqual([PREVIEW_PATH, RUN_PATH]);
			expect(post.mock.calls[1][1]).toEqual({
				subscriptionId: MONTHLY,
				subscriptionIds: [MONTHLY, RESUMED],
				asOf: AS_OF
			});
			expect(post.mock.calls[1][2]).toEqual({ headers: { 'Idempotency-Key': run.idempotencyKey } });
		});

		it('takes a new subscription id for every check', async () => {
			await call(run);
			await call(marieRun());

			const [first, second] = checks().map(([, body]) => body.subscriptionId);
			expect(checks()).toHaveLength(2);
			expect(first).toMatch(UUID_V4);
			expect(second).toMatch(UUID_V4);
			expect(second).not.toBe(first);
			expect(sent()).toHaveLength(2);
		});

		it.each([
			['a 404, as every API from before the route answers its path', legacyNotFound],
			['a 400', { status: 400, data: { message: ['asOf must be a Date'] } }],
			[
				'a 201 with a pass',
				{
					status: 201,
					data: { examined: 0, billed: 0, failed: 0, skipped: 0, results: [] }
				}
			],
			[
				'a 200 without preview',
				{ status: 200, data: { examined: 0, billed: 0, failed: 0, skipped: 0, results: [] } }
			],
			['a 201 that says preview: true', { status: 201, data: { preview: true, lines: [] } }],
			['a 200 whose preview is not true', { status: 200, data: { preview: 'true', lines: [] } }],
			['a 403', { status: 403, data: { message: 'Forbidden resource' } }]
		])('refuses a run when the check gets %s, and sends no run', async (_case, answer: RouteAnswer) => {
			checkAnswer = async () => answer;

			const refused = await call(run);

			expect(refused.isError).toBe(true);
			expect(refused.content[0].text).toContain('Could not run the billing');
			expect(refused.content[0].text).toContain(ROUTE_UNCONFIRMED);
			expect(refused.content[0].text).toContain('Nothing was billed.');
			expect(refused.content[0].text).not.toContain('marie-secret-token');
			expect(paths()).toEqual([PREVIEW_PATH]);
			expect(checks()).toHaveLength(1);
			expect(post.mock.calls[0][2].headers).toBeUndefined();
		});

		it('refuses a run when the check gets no answer, and sends no run', async () => {
			checkAnswer = () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:3000'));

			const refused = await call(run);

			expect(refused.isError).toBe(true);
			expect(refused.content[0].text).toContain(ROUTE_UNCONFIRMED);
			expect(refused.content[0].text).not.toContain('10.0.0.5');
			expect(paths()).toEqual([PREVIEW_PATH]);
			expect(warn).toHaveBeenCalledWith(expect.stringContaining('the check of the preview route failed'));
		});

		it('checks before every run and before no preview, remembering no confirmation', async () => {
			await call({});
			await call({ asOf: AS_OF, subscriptionIds: [MONTHLY, RESUMED] });
			await call(run);
			await call(marieRun());

			expect(checkOrder()).toEqual([false, false, true, false, true, false]);
			expect(paths()).toEqual([PREVIEW_PATH, PREVIEW_PATH, PREVIEW_PATH, RUN_PATH, PREVIEW_PATH, RUN_PATH]);
		});

		it('refuses the next run once a confirmed API answers the check without the route', async () => {
			const answers = [previewOfCheck(MONTHLY), legacyNotFound];
			checkAnswer = async () => answers.shift() ?? legacyNotFound;

			const answered = await call(run);
			const refused = await call(marieRun());

			expect(answered.isError).toBeFalsy();
			expect(refused.isError).toBe(true);
			expect(refused.content[0].text).toContain(ROUTE_UNCONFIRMED);
			expect(checkOrder()).toEqual([true, false, true]);
			expect(paths()).toEqual([PREVIEW_PATH, RUN_PATH, PREVIEW_PATH]);
		});

		it('never remembers a refusal: the call after it checks again', async () => {
			const answers = [legacyNotFound];
			checkAnswer = async (subscriptionId) => answers.shift() ?? previewOfCheck(subscriptionId);

			const refused = await call(run);
			const answered = await call(run);

			expect(refused.isError).toBe(true);
			expect(answered.isError).toBeFalsy();
			expect(checks()).toHaveLength(2);
			expect(sent()).toHaveLength(1);
		});
	});

	describe('its preview, the default', () => {
		it('answers the preview of the route that only previews from one POST, with no check before it, and writes nothing else', async () => {
			const answer = await call({ planId: PLAN, customerId: CUSTOMER });

			expect(answer.isError).toBeFalsy();
			expect(post).toHaveBeenCalledTimes(1);
			expect(checks()).toHaveLength(0);
			const [path, body, config] = post.mock.calls[0];
			expect(path).toBe(PREVIEW_PATH);
			expect(JSON.parse(JSON.stringify(body))).toEqual({ planId: PLAN, customerId: CUSTOMER, preview: true });
			expect(sentBodies()[0]).not.toHaveProperty('subscriptionId');
			expect(config).toBeUndefined();
			expect(parsed(answer)).toEqual({
				preview: true,
				effects: acmePreview(),
				warnings: [
					expect.stringContaining(`Previewed as of ${AS_OF}`),
					expect.stringContaining('It does not ask the payment provider')
				],
				previewToken: expect.any(String)
			});
		});

		it('never sends a preview to the route that runs, whatever the call states', async () => {
			await call({});
			await call({ preview: true, planId: PLAN });
			await call({ subscriptionIds: [MONTHLY, RESUMED], asOf: AS_OF });
			await call({ preview: true, subscriptionIds: [MONTHLY], asOf: AS_OF, async: true, limit: 5 });

			expect(paths()).toEqual([PREVIEW_PATH, PREVIEW_PATH, PREVIEW_PATH, PREVIEW_PATH]);
			expect(post.mock.calls.every(([, , config]) => config === undefined)).toBe(true);
		});

		it('refuses a preview on an API from before the route (404), saying nothing was billed, and asks no other route', async () => {
			previewAnswer = () => Promise.reject(refusalOf(404, NO_SUCH_ROUTE));

			const answer = await call({ planId: PLAN });

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('Could not preview the billing run');
			expect(answer.content[0].text).toContain(NO_PREVIEW_ROUTE);
			expect(answer.content[0].text).toContain('FEATURE_SUBSCRIPTION is off');
			expect(answer.content[0].text).toContain('Nothing was billed.');
			expect(answer.content[0].text).not.toContain('marie-secret-token');
			expect(answer.content[0].text).not.toContain('previewToken');
			expect(paths()).toEqual([PREVIEW_PATH]);
		});

		it('sends preview: true whether the caller states it or not, and never async, a limit or the subscriptionId it states', async () => {
			const stray = {
				async: true,
				subscriptionId: RESUMED,
				limit: 5,
				tenantId: TENANT,
				organizationId: ORGANIZATION
			};

			await call({ preview: true, subscriptionIds: [MONTHLY], asOf: AS_OF, ...stray });
			await call({ subscriptionIds: [MONTHLY], ...stray });

			expect(sentBodies()).toEqual([
				{ subscriptionId: MONTHLY, subscriptionIds: [MONTHLY], asOf: AS_OF, preview: true },
				{ subscriptionId: MONTHLY, subscriptionIds: [MONTHLY], preview: true }
			]);
			expect(sent().every(([, , config]) => config === undefined)).toBe(true);
			expect(checks()).toHaveLength(0);
		});

		it('sends the first named subscription again as subscriptionId with a named preview', async () => {
			await call({ subscriptionIds: [RESUMED, MONTHLY, INVOICED], asOf: AS_OF });

			expect(sentBodies()).toEqual([
				{ subscriptionId: RESUMED, subscriptionIds: [RESUMED, MONTHLY, INVOICED], asOf: AS_OF, preview: true }
			]);
		});

		it.each([
			['the due subscriptions', {}],
			['a plan', { planId: PLAN }],
			['a customer', { customerId: CUSTOMER }]
		])('sends no subscriptionId with a preview of %s, which names none', async (_case, selection) => {
			await call(selection);

			expect(sentBodies()).toEqual([{ ...selection, preview: true }]);
			expect(sentBodies()[0]).not.toHaveProperty('subscriptionId');
		});

		it('says to run with the asOf it was read at only when the call stated none, and warns of the provider only for a cycle billed', async () => {
			preview = { ...acmePreview(), lines: [(acmePreview().lines as unknown[])[2]], totals: [] };

			const stated = parsed(await call({ asOf: AS_OF }));
			const omitted = parsed(await call({}));

			expect(stated.warnings).toEqual([]);
			expect(omitted.warnings).toEqual([
				`Previewed as of ${AS_OF}. A run as of a later instant bills what is due then, and a resumed ` +
					"subscription's period starts at the run's own instant: run with asOf " +
					`${AS_OF} and the subscriptionIds of these lines to bill what this preview shows.`
			]);
		});

		it('shows a subscription without a payment method as the line the route fails, with its code, and warns what a run of it does', async () => {
			const [billed] = acmePreview().lines as unknown[];
			const unpaid = {
				subscriptionId: RESUMED,
				customerId: CUSTOMER,
				decision: 'FAIL',
				reason: 'SUBSCRIPTION_PAYMENT_METHOD_MISSING',
				message: 'No payment instrument is remembered for this subscription, so the cycle cannot be charged.',
				planId: PLAN,
				planChange: { planId: PLAN, applies: true },
				periodStart: AS_OF,
				periodEnd: '2027-01-01T00:00:00.000Z',
				billingDate: AS_OF
			};
			preview = {
				...acmePreview(),
				examined: 2,
				totals: [{ currency: 'EUR', amount: '120.000000', cycles: 1 }],
				lines: [billed, unpaid]
			};

			const both = parsed(await call({ asOf: AS_OF }));

			expect(both.effects.totals).toEqual([{ currency: 'EUR', amount: '120.000000', cycles: 1 }]);
			expect(both.effects.lines).toEqual([
				billed,
				{
					...unpaid,
					message:
						"The run would fail this cycle; reason says why. The route's own text is left out of this answer."
				}
			]);
			expect(both.warnings).toEqual([
				expect.stringContaining('It does not ask the payment provider'),
				expect.stringContaining('A line with decision FAIL is not billed')
			]);
			expect(both.warnings[1]).toContain('records the failed attempt');
			expect(both.warnings[1]).toContain('still settles a plan change scheduled for the period');

			preview = { ...acmePreview(), examined: 1, totals: [], lines: [unpaid] };

			const failing = parsed(await call({ asOf: AS_OF }));

			expect(failing.warnings).toEqual([expect.stringContaining('A line with decision FAIL is not billed')]);
		});

		it('withholds the text of a line the run would fail, keeping its code, and keeps the text of the other lines', async () => {
			preview = {
				...acmePreview(),
				lines: [
					{
						subscriptionId: MONTHLY,
						decision: 'FAIL',
						reason: 'SUBSCRIPTION_BILL_FAILED',
						message: DRIVER_ERROR
					},
					{
						subscriptionId: RESUMED,
						decision: 'FAIL',
						reason: 'SUBSCRIPTION_ITEMS_REQUIRED',
						message: `SUBSCRIPTION_ITEMS_REQUIRED: ${DRIVER_ERROR}`
					},
					(acmePreview().lines as unknown[])[2]
				]
			};

			const answer = await call({ asOf: AS_OF });
			const { lines } = parsed(answer).effects;

			expect(lines[0]).toEqual({
				subscriptionId: MONTHLY,
				decision: 'FAIL',
				reason: 'SUBSCRIPTION_BILL_FAILED',
				message:
					'The cycle of this subscription could not be read, on an error the route did not foresee. Its text ' +
					"is left out of this answer and of the MCP server's log."
			});
			expect(lines[1]).toEqual({
				subscriptionId: RESUMED,
				decision: 'FAIL',
				reason: 'SUBSCRIPTION_ITEMS_REQUIRED',
				message:
					"The run would fail this cycle; reason says why. The route's own text is left out of this answer."
			});
			expect(lines[2]).toEqual((acmePreview().lines as unknown[])[2]);
			expect(answer.content[0].text).not.toContain('hunter2');
			expect(answer.content[0].text).not.toContain('10.0.0.5');
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining(`subscription ${MONTHLY} failed with SUBSCRIPTION_BILL_FAILED`)
			);
			for (const secret of ['hunter2', '10.0.0.5', 'QueryFailedError']) {
				expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
			}
		});

		it('refuses an answer that is not a preview, and sends no run', async () => {
			preview = { examined: 1, billed: 1, failed: 0, skipped: 0, results: [] };

			const answer = await call({});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('Could not preview the billing run');
			expect(answer.content[0].text).toContain('answered something that is no preview');
			expect(answer.content[0].text).not.toContain('previewToken');
			expect(paths()).toEqual([PREVIEW_PATH]);
		});

		it("answers a refusal of the route with the API's reason only, never the request or its token", async () => {
			previewAnswer = () =>
				Promise.reject(
					refusalOf(400, 'SUBSCRIPTION_BILLING_RUN_FUTURE_DATE: a run bills as of a moment that has come.')
				);

			const answer = await call({ asOf: '2027-01-01T00:00:00.000Z' });

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('Could not preview the billing run');
			expect(answer.content[0].text).toContain('SUBSCRIPTION_BILLING_RUN_FUTURE_DATE');
			expect(answer.content[0].text).not.toContain(NO_PREVIEW_ROUTE);
			expect(answer.content[0].text).not.toContain('marie-secret-token');
		});
	});

	describe('a real run', () => {
		it('runs only on preview: false, naming its subscriptions and sending the key as its Idempotency-Key', async () => {
			const answer = await call({ ...run, planId: PLAN });

			expect(answer.isError).toBeFalsy();
			expect(parsed(answer)).toEqual({ preview: false, committed: true, result: acmeOutcome() });
			expect(sent()).toHaveLength(1);
			const [path, body, config] = sent()[0];
			expect(path).toBe(RUN_PATH);
			expect(JSON.parse(JSON.stringify(body))).toEqual({
				subscriptionId: MONTHLY,
				subscriptionIds: [MONTHLY, RESUMED],
				asOf: AS_OF,
				planId: PLAN
			});
			expect(config).toEqual({ headers: { 'Idempotency-Key': run.idempotencyKey } });
		});

		it('sends the first named subscription again as subscriptionId with a run', async () => {
			await call({ ...run, subscriptionIds: [INVOICED, RESUMED, MONTHLY] });

			expect(sentBodies()).toEqual([
				{ subscriptionId: INVOICED, subscriptionIds: [INVOICED, RESUMED, MONTHLY], asOf: AS_OF }
			]);
		});

		it('never sends preview, async, a limit or the subscriptionId the caller states with a run', async () => {
			await call({ ...run, async: true, subscriptionId: INVOICED, limit: 5, tenantId: TENANT });

			expect(sentBodies()).toEqual([
				{ subscriptionId: MONTHLY, subscriptionIds: [MONTHLY, RESUMED], asOf: AS_OF }
			]);
		});

		it.each([
			['no selection', {}],
			['a plan and a customer but no subscriptions', { planId: PLAN, customerId: CUSTOMER }]
		])(
			'refuses a run with %s, so the route never runs its unrecorded pass, and sends nothing',
			async (_case, selection) => {
				const answer = await call({ ...selection, preview: false, idempotencyKey: run.idempotencyKey });

				expect(answer.isError).toBe(true);
				expect(answer.content[0].text).toContain('A run names the subscriptions it bills');
				expect(post).not.toHaveBeenCalled();
			}
		);

		it('refuses a run without a key, or with one the route would not record, and sends nothing', async () => {
			const { idempotencyKey: _key, ...keyless } = run;

			const missing = await call(keyless);
			const short = await call({ ...run, idempotencyKey: 'run-1' });
			const padded = await call({ ...run, idempotencyKey: '   run-1     ' });

			expect(missing.isError).toBe(true);
			expect(missing.content[0].text).toContain('needs an idempotencyKey');
			expect(short.isError).toBe(true);
			expect(short.content[0].text).toContain('an idempotencyKey of at least 8 characters');
			expect(padded.isError).toBe(true);
			expect(padded.content[0].text).toContain('an idempotencyKey of at least 8 characters');
			expect(post).not.toHaveBeenCalled();
		});

		it('sends the key trimmed, as the route reads it', async () => {
			await call({ ...run, idempotencyKey: `  ${run.idempotencyKey}  ` });

			expect(sent()[0][2]).toEqual({ headers: { 'Idempotency-Key': run.idempotencyKey } });
		});

		it('answers a repeated key with the first result, running once', async () => {
			const first = await call(run);
			const again = await call(run);

			expect(parsed(again)).toEqual(parsed(first));
			expect(sent()).toHaveLength(1);
		});

		it('withholds the text of each failed cycle, keeping its code, the counts and the operation', async () => {
			outcome = {
				...acmeOutcome(),
				billed: 1,
				failed: 2,
				results: [
					{ subscriptionId: MONTHLY, billingId: 'cycle-1', status: 'PAID', replayed: false },
					{
						subscriptionId: RESUMED,
						status: 'FAILED',
						replayed: false,
						errorCode: 'SUBSCRIPTION_BILL_FAILED',
						message: DRIVER_ERROR
					},
					{
						subscriptionId: INVOICED,
						billingId: 'cycle-3',
						status: 'FAILED',
						replayed: false,
						errorCode: 'SUBSCRIPTION_CHARGE_DECLINED',
						message: PROVIDER_TEXT,
						nextRetryAt: '2026-12-04T00:00:00.000Z'
					}
				]
			};

			const answer = await call({ ...run, subscriptionIds: [MONTHLY, RESUMED, INVOICED] });
			const { result } = parsed(answer);

			expect(result).toMatchObject({ examined: 2, billed: 1, failed: 2, operationId: OPERATION });
			expect(result.results).toEqual([
				{ subscriptionId: MONTHLY, billingId: 'cycle-1', status: 'PAID', replayed: false },
				{
					subscriptionId: RESUMED,
					status: 'FAILED',
					replayed: false,
					errorCode: 'SUBSCRIPTION_BILL_FAILED',
					message:
						'The run could not bill this subscription, on an error the route did not foresee. Its text is left ' +
						"out of this answer and of the MCP server's log; the run's operation keeps it."
				},
				{
					subscriptionId: INVOICED,
					billingId: 'cycle-3',
					status: 'FAILED',
					replayed: false,
					errorCode: 'SUBSCRIPTION_CHARGE_DECLINED',
					message:
						"The run could not bill this subscription; errorCode says why. The route's own text is left out of " +
						'this answer.',
					nextRetryAt: '2026-12-04T00:00:00.000Z'
				}
			]);
			for (const secret of ['hunter2', '10.0.0.5', 'marie@acme.example', 'risk score']) {
				expect(answer.content[0].text).not.toContain(secret);
			}
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining(`subscription ${INVOICED} failed with SUBSCRIPTION_CHARGE_DECLINED`)
			);
		});

		it('logs the subscription, the code and the length of the text withheld, never the text', async () => {
			outcome = {
				...acmeOutcome(),
				billed: 0,
				failed: 3,
				results: [
					{
						subscriptionId: RESUMED,
						status: 'FAILED',
						replayed: false,
						errorCode: 'SUBSCRIPTION_BILL_FAILED',
						message: DRIVER_ERROR
					},
					{
						subscriptionId: INVOICED,
						status: 'FAILED',
						replayed: false,
						errorCode: 'SUBSCRIPTION_CHARGE_DECLINED',
						message: PROVIDER_TEXT
					},
					{
						subscriptionId: 'marie@acme.example',
						status: 'FAILED',
						replayed: false,
						errorCode: 'password=hunter2',
						message: PROVIDER_TEXT
					}
				]
			};

			await call({ ...run, subscriptionIds: [MONTHLY, RESUMED, INVOICED] });

			const withheld = (length: number) =>
				`its text (${length} characters) is withheld from this log and from the answer`;
			expect(warn.mock.calls).toEqual([
				[
					`subscriptions_billing_run: subscription ${RESUMED} failed with SUBSCRIPTION_BILL_FAILED; ` +
						withheld(DRIVER_ERROR.length)
				],
				[
					`subscriptions_billing_run: subscription ${INVOICED} failed with SUBSCRIPTION_CHARGE_DECLINED; ` +
						withheld(PROVIDER_TEXT.length)
				],
				[
					'subscriptions_billing_run: subscription not named failed with SUBSCRIPTION_BILL_FAILED (the route ' +
						`stated no code); ${withheld(PROVIDER_TEXT.length)}`
				]
			]);
			for (const secret of [
				'hunter2',
				'10.0.0.5',
				'QueryFailedError',
				'marie@acme.example',
				'4242',
				'risk score'
			]) {
				expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
			}
		});

		it('answers a code that is not one as the unforeseen failure, so no text passes as a code', async () => {
			outcome = {
				...acmeOutcome(),
				results: [
					{
						subscriptionId: MONTHLY,
						status: 'FAILED',
						replayed: false,
						errorCode: 'connect ECONNREFUSED 10.0.0.5:5432'
					}
				]
			};

			const answer = await call(run);

			expect(parsed(answer).result.results[0]).toMatchObject({ errorCode: 'SUBSCRIPTION_BILL_FAILED' });
			expect(answer.content[0].text).not.toContain('10.0.0.5');
		});

		it('maps the refusal of a second live run (409) as the other tools map errors, and lets the same key try again', async () => {
			const refusals = [
				refusalOf(
					409,
					`SUBSCRIPTION_BILLING_RUN_IN_PROGRESS: run ${OPERATION} of this organization has not finished; start another once it has.`
				)
			];
			runAnswer = async () => {
				const refusal = refusals.shift();
				if (refusal) {
					throw refusal;
				}
				return outcome;
			};

			const refused = await call(run);
			const retried = await call(run);

			expect(refused.isError).toBe(true);
			expect(refused.content[0].text).toContain('Could not run the billing');
			expect(refused.content[0].text).toContain('SUBSCRIPTION_BILLING_RUN_IN_PROGRESS');
			expect(refused.content[0].text).not.toContain('marie-secret-token');
			expect(retried.isError).toBeFalsy();
			expect(sent().map(([, , config]) => config)).toEqual([
				{ headers: { 'Idempotency-Key': run.idempotencyKey } },
				{ headers: { 'Idempotency-Key': run.idempotencyKey } }
			]);
		});

		it.each([
			[403, 'Forbidden resource'],
			[400, 'SUBSCRIPTION_BILLING_RUN_KEY_INVALID: an Idempotency-Key is 8 to 255 characters long.']
		])('maps a %s of the route with its reason', async (status, reason) => {
			runAnswer = () => Promise.reject(refusalOf(status, reason));

			const answer = await call(run);

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain(
				`Could not run the billing: Request failed with status code ${status}`
			);
			expect(answer.content[0].text).toContain(reason);
		});
	});

	describe('a real run committed with its previewToken', () => {
		const selection = { subscriptionIds: [MONTHLY, RESUMED], asOf: AS_OF };

		it('reads the preview again from the route that only previews, checks before its run, then runs', async () => {
			const { previewToken } = parsed(await call(selection));

			const answer = await call({ ...run, previewToken });

			expect(answer.isError).toBeFalsy();
			const sentSelection = { ...selection, subscriptionId: MONTHLY };
			expect(sentBodies()).toEqual([
				{ ...sentSelection, preview: true },
				{ ...sentSelection, preview: true },
				sentSelection
			]);
			// The preview call, then the commit: the preview it reads again, the check before the run, the run.
			expect(checkOrder()).toEqual([false, false, true, false]);
			expect(paths()).toEqual([PREVIEW_PATH, PREVIEW_PATH, PREVIEW_PATH, RUN_PATH]);
		});

		it('sends no run when the check before it fails, after the preview it read again matched', async () => {
			const { previewToken } = parsed(await call(selection));
			checkAnswer = async () => legacyNotFound;

			const answer = await call({ ...run, previewToken });

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain(ROUTE_UNCONFIRMED);
			expect(checkOrder()).toEqual([false, false, true]);
			expect(paths()).toEqual([PREVIEW_PATH, PREVIEW_PATH, PREVIEW_PATH]);
			expect(sentBodies().every((body) => body.preview === true)).toBe(true);
		});

		it('refuses the run once the preview changed, and bills nothing', async () => {
			const { previewToken } = parsed(await call(selection));
			preview = { ...acmePreview(), totals: [{ currency: 'EUR', amount: '360.000000', cycles: 2 }] };

			const answer = await call({ ...run, previewToken });

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('the effects changed since the preview');
			expect(sentBodies().every((body) => body.preview === true)).toBe(true);
		});

		it('after a run billed and its answer was lost, refuses its token saying how to recover, and the same key without it answers the recorded run', async () => {
			const { previewToken } = parsed(await call(selection));
			// The route as it keeps runs: a key's first run bills, after which its preview shows the cycles no longer
			// due, and the same key again answers the run recorded under it.
			const recorded = new Map<unknown, Record<string, unknown>>();
			runAnswer = async (config) => {
				const key = (config?.headers as Record<string, unknown> | undefined)?.['Idempotency-Key'];
				const first = recorded.get(key);
				if (first) {
					return first;
				}
				recorded.set(key, acmeOutcome());
				preview = {
					...acmePreview(),
					totals: [],
					lines: [MONTHLY, RESUMED].map((subscriptionId) => ({
						subscriptionId,
						decision: 'REFUSE',
						reason: 'SUBSCRIPTION_NOT_DUE',
						message: `SUBSCRIPTION_NOT_DUE: the cycle is due on 2027-01-01T00:00:00.000Z, after the run's date ${AS_OF}.`
					}))
				};
				throw Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
			};
			const runs = () => sent().filter(([, body]) => (body as { preview?: unknown }).preview !== true);

			const lost = await call({ ...run, previewToken });
			const retried = await call({ ...run, previewToken });
			const runsBeforeRecovery = runs().length;
			const recovered = await call(run);

			expect(lost.isError).toBe(true);
			expect(lost.content[0].text).toContain('Could not run the billing');
			expect(retried.isError).toBe(true);
			expect(retried.content[0].text).toContain('the effects changed since the preview');
			expect(retried.content[0].text).toContain(
				'repeat the call with the same idempotencyKey and no previewToken. The route answers with the run it ' +
					'recorded if there is one, and otherwise runs the named subscriptionIds.'
			);
			expect(runsBeforeRecovery).toBe(1);
			expect(recovered.isError).toBeFalsy();
			expect(parsed(recovered)).toEqual({ preview: false, committed: true, result: acmeOutcome() });
			expect(runs().map(([, , config]) => config)).toEqual([
				{ headers: { 'Idempotency-Key': run.idempotencyKey } },
				{ headers: { 'Idempotency-Key': run.idempotencyKey } }
			]);
			expect(recorded.size).toBe(1);
		});

		it('refuses a token without a stated asOf before anything is sent, since a preview as of now never repeats', async () => {
			const { asOf: _asOf, ...asOfNow } = selection;
			const { previewToken } = parsed(await call(asOfNow));
			const { asOf: _runAsOf, ...runAsOfNow } = run;

			const answer = await call({ ...runAsOfNow, previewToken });

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain(
				'A previewToken commits only a run previewed and committed as of the same stated asOf'
			);
			expect(sent()).toHaveLength(1);
			expect(checks()).toHaveLength(0);
		});

		it('refuses a token on a run that names no subscriptions before anything is sent', async () => {
			const { previewToken } = parsed(await call({ asOf: AS_OF }));

			const answer = await call({
				asOf: AS_OF,
				preview: false,
				idempotencyKey: run.idempotencyKey,
				previewToken
			});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('A run names the subscriptions it bills');
			expect(sent()).toHaveLength(1);
			expect(checks()).toHaveLength(0);
		});
	});
});
