/**
 * `subscriptions_billing_run` is a thin tool over `POST /subscriptions/billing-run`. Called without `preview: false` it
 * sends one request that always carries `preview: true`, which the route answers with its own preview and writes
 * nothing for. A real run names the subscriptions it bills and sends the caller's key as its `Idempotency-Key`, which
 * makes the route record it as an operation; a call that would reach the route's unrecorded pass is refused before it
 * is sent. The text of a cycle that failed never reaches the caller: its code and a sentence of the tool's own do.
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
const PLAN = '00000000-0000-4000-8000-000000000010';
const MONTHLY = '00000000-0000-4000-8000-000000000020';
const RESUMED = '00000000-0000-4000-8000-000000000021';
const INVOICED = '00000000-0000-4000-8000-000000000022';
const CUSTOMER = '00000000-0000-4000-8000-000000000030';
const OPERATION = '00000000-0000-4000-8000-000000000090';

const RUN_PATH = '/api/subscriptions/billing-run';
const AS_OF = '2026-12-01T00:00:00.000Z';

/** What a cycle threw as the route passes it on: text no caller should read. */
const DRIVER_ERROR =
	'QueryFailedError: duplicate key value violates unique constraint "subscription_billing_pkey" ' +
	'(host=10.0.0.5 user=gauzy password=hunter2)';
const PROVIDER_TEXT = 'Card 4242 of marie@acme.example was declined by the issuer (risk score 97)';

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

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

/** A refusal as the HTTP client throws it: the request it sent, with the caller's token, and the API's answer. */
function refusalOf(status: number, message: string): Error {
	return Object.assign(new Error(`Request failed with status code ${status}`), {
		config: { headers: { Authorization: 'Bearer marie-secret-token' } },
		response: { status, data: { message } }
	});
}

/** A call no spec expects: refused, so it never reaches the HTTP client while the spec reports the call. */
const unexpectedCall = () => Promise.reject(new Error('An unexpected call reached the API client'));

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
	let run: ReturnType<typeof marieRun>;
	let post: jest.SpyInstance;
	let warn: jest.SpyInstance;
	let otherCalls: jest.SpyInstance[];

	const call = async (args: Record<string, unknown>) =>
		(await client.callTool({ name: 'subscriptions_billing_run', arguments: args })) as CallAnswer;

	/** The bodies the tool sent, as JSON carries them. */
	const sentBodies = () => post.mock.calls.map(([, body]) => JSON.parse(JSON.stringify(body)));

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		preview = acmePreview();
		outcome = acmeOutcome();
		run = marieRun();
		post = jest.spyOn(apiClient, 'post').mockImplementation(async (_path: string, body: unknown) => {
			const asked = body as { preview?: unknown } | undefined;
			if (asked?.preview === true) {
				return preview as never;
			}
			return outcome as never;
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
		});

		it('declares a domain preview over the billing run route, under SUBSCRIPTIONS_BILL', () => {
			expect(declaredToolMetadata('subscriptions_billing_run')).toEqual({
				group: 'subscriptions',
				feature: 'FEATURE_SUBSCRIPTION',
				permissions: ['SUBSCRIPTIONS_BILL'],
				route: { method: 'POST', path: RUN_PATH },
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

	describe('its preview, the default', () => {
		it("answers the route's own preview from one POST that carries preview: true, and writes nothing else", async () => {
			const answer = await call({ planId: PLAN, customerId: CUSTOMER });

			expect(answer.isError).toBeFalsy();
			expect(post).toHaveBeenCalledTimes(1);
			const [path, body, config] = post.mock.calls[0];
			expect(path).toBe(RUN_PATH);
			expect(JSON.parse(JSON.stringify(body))).toEqual({ planId: PLAN, customerId: CUSTOMER, preview: true });
			expect(config).toBeUndefined();
			expect(parsed(answer)).toEqual({
				preview: true,
				effects: acmePreview(),
				warnings: [expect.stringContaining(`Previewed as of ${AS_OF}`), expect.stringContaining('payer')],
				previewToken: expect.any(String)
			});
		});

		it('sends preview: true whether the caller states it or not, and never async, a single subscription or a limit', async () => {
			const stray = {
				async: true,
				subscriptionId: MONTHLY,
				limit: 5,
				tenantId: TENANT,
				organizationId: ORGANIZATION
			};

			await call({ preview: true, subscriptionIds: [MONTHLY], asOf: AS_OF, ...stray });
			await call({ subscriptionIds: [MONTHLY], ...stray });

			expect(sentBodies()).toEqual([
				{ subscriptionIds: [MONTHLY], asOf: AS_OF, preview: true },
				{ subscriptionIds: [MONTHLY], preview: true }
			]);
			expect(post.mock.calls.every(([, , config]) => config === undefined)).toBe(true);
		});

		it('previews every due subscription when the call names none, still as a preview', async () => {
			await call({});

			expect(sentBodies()).toEqual([{ preview: true }]);
		});

		it('says to run with the asOf it was read at only when the call stated none, and warns of the payer only for a cycle billed', async () => {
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
					'The cycle of this subscription could not be read, on an error the route did not foresee. The MCP ' +
					'server logged its reason.'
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
		});

		it('refuses an answer that is not a preview, which an API older than the route preview sends', async () => {
			preview = { examined: 1, billed: 1, failed: 0, skipped: 0, results: [] };

			const answer = await call({});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('Could not preview the billing run');
			expect(answer.content[0].text).toContain('answered no preview');
			expect(answer.content[0].text).not.toContain('previewToken');
		});

		it("answers a refusal of the route with the API's reason only, never the request or its token", async () => {
			post.mockRejectedValueOnce(
				refusalOf(400, 'SUBSCRIPTION_BILLING_RUN_FUTURE_DATE: a run bills as of a moment that has come.')
			);

			const answer = await call({ asOf: '2027-01-01T00:00:00.000Z' });

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('Could not preview the billing run');
			expect(answer.content[0].text).toContain('SUBSCRIPTION_BILLING_RUN_FUTURE_DATE');
			expect(answer.content[0].text).not.toContain('marie-secret-token');
		});
	});

	describe('a real run', () => {
		it('runs only on preview: false, naming its subscriptions and sending the key as its Idempotency-Key', async () => {
			const answer = await call({ ...run, planId: PLAN });

			expect(answer.isError).toBeFalsy();
			expect(parsed(answer)).toEqual({ preview: false, committed: true, result: acmeOutcome() });
			expect(post).toHaveBeenCalledTimes(1);
			const [path, body, config] = post.mock.calls[0];
			expect(path).toBe(RUN_PATH);
			expect(JSON.parse(JSON.stringify(body))).toEqual({
				subscriptionIds: [MONTHLY, RESUMED],
				asOf: AS_OF,
				planId: PLAN
			});
			expect(config).toEqual({ headers: { 'Idempotency-Key': run.idempotencyKey } });
		});

		it('never sends preview, async, a single subscription or a limit with a run', async () => {
			await call({ ...run, async: true, subscriptionId: MONTHLY, limit: 5, tenantId: TENANT });

			expect(sentBodies()).toEqual([{ subscriptionIds: [MONTHLY, RESUMED], asOf: AS_OF }]);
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

			expect(post.mock.calls[0][2]).toEqual({ headers: { 'Idempotency-Key': run.idempotencyKey } });
		});

		it('answers a repeated key with the first result, running once', async () => {
			const first = await call(run);
			const again = await call(run);

			expect(parsed(again)).toEqual(parsed(first));
			expect(post).toHaveBeenCalledTimes(1);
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
						'The run could not bill this subscription, on an error the route did not foresee. The MCP server ' +
						'logged its reason.'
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
			post.mockRejectedValueOnce(
				refusalOf(
					409,
					`SUBSCRIPTION_BILLING_RUN_IN_PROGRESS: run ${OPERATION} of this organization has not finished; start another once it has.`
				)
			);

			const refused = await call(run);
			const retried = await call(run);

			expect(refused.isError).toBe(true);
			expect(refused.content[0].text).toContain('Could not run the billing');
			expect(refused.content[0].text).toContain('SUBSCRIPTION_BILLING_RUN_IN_PROGRESS');
			expect(refused.content[0].text).not.toContain('marie-secret-token');
			expect(retried.isError).toBeFalsy();
			expect(post).toHaveBeenCalledTimes(2);
			expect(post.mock.calls.map(([, , config]) => config)).toEqual([
				{ headers: { 'Idempotency-Key': run.idempotencyKey } },
				{ headers: { 'Idempotency-Key': run.idempotencyKey } }
			]);
		});

		it.each([
			[403, 'Forbidden resource'],
			[400, 'SUBSCRIPTION_BILLING_RUN_KEY_INVALID: an Idempotency-Key is 8 to 255 characters long.']
		])('maps a %s of the route with its reason', async (status, reason) => {
			post.mockRejectedValueOnce(refusalOf(status, reason));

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

		it('reads the preview again, then runs, when the route still previews the same', async () => {
			const { previewToken } = parsed(await call(selection));

			const answer = await call({ ...run, previewToken });

			expect(answer.isError).toBeFalsy();
			expect(sentBodies()).toEqual([{ ...selection, preview: true }, { ...selection, preview: true }, selection]);
		});

		it('refuses the run once the preview changed, and bills nothing', async () => {
			const { previewToken } = parsed(await call(selection));
			preview = { ...acmePreview(), totals: [{ currency: 'EUR', amount: '360.000000', cycles: 2 }] };

			const answer = await call({ ...run, previewToken });

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('the effects changed since the preview');
			expect(sentBodies().every((body) => body.preview === true)).toBe(true);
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
			expect(post).toHaveBeenCalledTimes(1);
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
			expect(post).toHaveBeenCalledTimes(1);
		});
	});
});
