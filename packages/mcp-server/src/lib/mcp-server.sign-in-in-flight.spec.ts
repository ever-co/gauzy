import { getEventListeners } from 'node:events';
import type { Client as SdkClient } from '@modelcontextprotocol/sdk/client/index.js';
import type { GauzyApiClient } from './common/api-client';
import type { runWithAuthKey as RunWithAuthKey } from './common/auth-context';
import type { AuthManager } from './common/auth-manager';
import type { ExtendedMcpServer } from './mcp-server';

/**
 * The server signs in as it starts (GAUZY_AUTO_LOGIN) and does not wait for the answer. Most tools read the tenant and
 * the organization of the signed-in user before they send anything: called meanwhile, such a tool found none and
 * answered "Organization ID not available. Please ensure you are logged in", though the same call a few seconds later
 * worked. A tool now waits for the sign-in in flight before it runs, for as long as a request may take.
 */

// Every test starts a server of its own with every tool of the package, and the first one compiles them
jest.setTimeout(120000);

const API_TOKEN = `gzp_${'A1b2-C3d4_'.repeat(4)}xyz`;
const OPERATOR = { email: 'operator@example.com', password: 'operator-password' };
const LINA = { email: 'lina@example.com', password: 'lina-password' };

const mockEnvironment = {
	production: false,
	envName: 'test',
	nodeEnv: 'test',
	mcpAppName: 'Gauzy MCP Server',
	appId: 'co.gauzy.mcp-server',
	baseUrl: 'http://api.test',
	apiTimeout: 1000,
	debug: false,
	auth: { autoLogin: true, email: OPERATOR.email, password: OPERATOR.password, apiToken: '' }
};
jest.mock('./environments/environment', () => ({ environment: mockEnvironment }));

// What a tool writes to the log when it fails is not what these tests read
jest.mock('@nestjs/common', () => {
	class SilentLogger {
		log = () => undefined;
		warn = () => undefined;
		error = () => undefined;
		debug = () => undefined;
	}
	return { ...jest.requireActual('@nestjs/common'), Logger: SilentLogger };
});

interface IFakeRequest {
	method: string;
	url: string;
	authorization?: string;
	params?: Record<string, unknown>;
	body?: Record<string, unknown>;
}

interface IFakeReply {
	status: number;
	data?: unknown;
}

type FakeRoute = (request: IFakeRequest) => IFakeReply | Promise<IFakeReply>;

/** The API the server talks to in a test: each test answers its requests, when it chooses to */
let mockServer: FakeRoute;
const mockRequests: IFakeRequest[] = [];

/** Takes the place of axios' HTTP adapter: nothing leaves the process */
async function mockAdapter(config: any) {
	const { AxiosError } = jest.requireActual('axios');
	const request: IFakeRequest = {
		method: String(config.method).toUpperCase(),
		url: config.url,
		authorization: config.headers?.Authorization,
		params: config.params,
		body: config.data ? JSON.parse(config.data) : undefined
	};
	mockRequests.push(request);
	const reply = await mockServer(request);
	const response = { data: reply.data, status: reply.status, statusText: '', headers: {}, config, request: {} };
	if (reply.status >= 400) {
		throw new AxiosError(
			`Request failed with status code ${reply.status}`,
			'ERR_BAD_REQUEST',
			config,
			{},
			response
		);
	}
	return response;
}

jest.mock('axios', () => {
	const actual = jest.requireActual('axios');
	const create = (config: Record<string, unknown>) => actual.default.create({ ...config, adapter: mockAdapter });
	return { ...actual, __esModule: true, default: { ...actual.default, create } };
});

/** An access token the server reads an expiry from, an hour ahead; its subject names whose it is */
const accessToken = (name: string) =>
	[
		Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
		Buffer.from(JSON.stringify({ sub: name, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'),
		'signature'
	].join('.');

const TIMER_STATUS = '/api/timesheet/timer/status';
const OPERATOR_SCOPE = { tenantId: 'tenant-1', organizationId: 'organization-1' };
const LINA_SCOPE = { tenantId: 'tenant-2', organizationId: 'organization-2' };
const UNAUTHORIZED: IFakeReply = { status: 401, data: { statusCode: 401, message: 'Unauthorized' } };
const RUNNING = { running: false };
/** What a tool that reads the tenant and the organization first answers when its caller has no session */
const NO_ORGANIZATION = 'Organization ID not available';
/** Why the sign-in with the configured email and password gave no session, as a tool and a request say it */
const EMAIL_SIGN_IN_FAILED = 'the sign-in with GAUZY_AUTH_EMAIL and GAUZY_AUTH_PASSWORD failed';
/** Part of why GAUZY_API_TOKEN gave no session, when the API refused it */
const API_TOKEN_REFUSED = 'Create a new token in Settings > API Tokens';

/** They report the server, the sign-in or the sessions, and need none */
const NEEDS_NO_SIGN_IN = 'needs no sign-in';
/** They refuse every call, before they read who is signed in: the Gauzy API has no route for what they would do */
const NO_API_ROUTE = 'the Gauzy API has no route for it';
/** The arguments built from their schema, an empty list, leave them nothing to send */
const NOTHING_TO_SEND = 'nothing to send';
/** The arguments built from their schema fail the tool's own check before it reads who is signed in */
const ARGUMENTS_REFUSED = 'the arguments built fail its check';

/** The tools that give no reason for a failed sign-in, and why */
const GIVES_NO_SIGN_IN_REASON: Record<string, string> = {
	get_auth_status: NEEDS_NO_SIGN_IN,
	get_session_info: NEEDS_NO_SIGN_IN,
	cleanup_sessions: NEEDS_NO_SIGN_IN,
	get_server_info: NEEDS_NO_SIGN_IN,
	test_mcp_capabilities: NEEDS_NO_SIGN_IN,

	bulk_update_tasks: NOTHING_TO_SEND,
	bulk_delete_tasks: NOTHING_TO_SEND,
	bulk_create_organization_contacts: NOTHING_TO_SEND,
	bulk_update_organization_contacts: NOTHING_TO_SEND,

	// It is told `confirm: false`
	delete_activity_logs: ARGUMENTS_REFUSED,

	get_daily_plan_statistics: NO_API_ROUTE,
	update_organization_contact_by_employee: NO_API_ROUTE,
	get_organization_contact_statistics: NO_API_ROUTE,
	get_goal_statistics: NO_API_ROUTE,
	align_goals: NO_API_ROUTE,
	get_key_result_statistics: NO_API_ROUTE,
	update_deal_stage: NO_API_ROUTE,
	get_deal_statistics: NO_API_ROUTE,
	add_deal_property: NO_API_ROUTE,
	update_deal_property: NO_API_ROUTE,
	remove_deal_property: NO_API_ROUTE,
	get_deals_pipeline: NO_API_ROUTE,
	search_deals: NO_API_ROUTE,
	update_candidate_status: NO_API_ROUTE,
	rate_candidate: NO_API_ROUTE,
	update_payment_status: NO_API_ROUTE,
	get_payment_statistics: NO_API_ROUTE,
	process_payment: NO_API_ROUTE,
	refund_payment: NO_API_ROUTE,
	search_payments: NO_API_ROUTE,
	archive_merchant: NO_API_ROUTE,
	restore_merchant: NO_API_ROUTE,
	search_merchants: NO_API_ROUTE,
	get_merchant_statistics: NO_API_ROUTE,
	update_equipment_status: NO_API_ROUTE,
	assign_equipment: NO_API_ROUTE,
	unassign_equipment: NO_API_ROUTE,
	get_my_equipment: NO_API_ROUTE,
	get_equipment_statistics: NO_API_ROUTE,
	search_equipment: NO_API_ROUTE,
	cancel_time_off_request: NO_API_ROUTE,
	get_employee_awards_statistics: NO_API_ROUTE,
	get_activity_log: NO_API_ROUTE,
	create_activity_log: NO_API_ROUTE
};

/** The part of a tool's JSON schema read to build arguments it accepts */
interface IJsonSchema {
	type?: string | string[];
	format?: string;
	enum?: unknown[];
	const?: unknown;
	minimum?: number;
	minLength?: number;
	minItems?: number;
	items?: IJsonSchema;
	properties?: Record<string, IJsonSchema>;
	required?: string[];
	anyOf?: IJsonSchema[];
	oneOf?: IJsonSchema[];
}

const SAMPLE_STRINGS: Record<string, string> = {
	uuid: '00000000-0000-4000-8000-000000000001',
	'date-time': '2026-01-01T00:00:00.000Z',
	date: '2026-01-01',
	email: 'someone@example.com',
	uri: 'https://example.com'
};

/** A value a schema accepts in most cases, with the properties it requires and no other */
function sampleOf(schema: IJsonSchema): unknown {
	if (schema.const !== undefined) {
		return schema.const;
	}
	if (schema.enum?.length) {
		return schema.enum[0];
	}
	const branch = schema.anyOf?.[0] ?? schema.oneOf?.[0];
	if (branch) {
		return sampleOf(branch);
	}
	const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
	switch (type) {
		case 'string':
			return SAMPLE_STRINGS[schema.format ?? ''] ?? 'x'.repeat(Math.max(1, schema.minLength ?? 1));
		case 'number':
		case 'integer':
			return schema.minimum ?? 1;
		case 'boolean':
			return false;
		case 'array':
			return Array.from({ length: schema.minItems ?? 0 }, () => sampleOf(schema.items ?? {}));
		case 'object':
			return sampleArgumentsOf(schema);
		default:
			return 'x';
	}
}

/** Arguments a tool's schema accepts in most cases: the ones it requires */
const sampleArgumentsOf = (schema: IJsonSchema): Record<string, unknown> =>
	Object.fromEntries((schema.required ?? []).map((key) => [key, sampleOf(schema.properties?.[key] ?? {})]));

/** What `POST /api/auth/login` answers to credentials it accepts */
const signedIn = (token: string): IFakeReply => ({
	status: 200,
	data: { token, refresh_token: 'refresh-1', user: { id: `user-of-${token}` } }
});

/** Whose access token a request carries */
const subjectOf = (request: IFakeRequest): string | undefined => {
	const payload = request.authorization?.split('.')[1];
	return payload ? JSON.parse(Buffer.from(payload, 'base64url').toString()).sub : undefined;
};

/** What `GET /api/user/me` answers: the tenant and the organization of whoever the token is */
const me = (request: IFakeRequest): IFakeReply => {
	const scope = subjectOf(request) === 'lina' ? LINA_SCOPE : OPERATOR_SCOPE;
	return {
		status: 200,
		data: { id: 'user-1', tenantId: scope.tenantId, employee: { organizationId: scope.organizationId } }
	};
};

const callsTo = (url: string) => mockRequests.filter((request) => request.url === url);

/**
 * The API: a test answers the routes of a sign-in; every other route answers as the API does, 401 to a request that
 * carries no token
 */
function serve(routes: { login?: FakeRoute; exchange?: FakeRoute }) {
	mockServer = (request) => {
		if (request.url === '/api/auth/login' && routes.login) {
			return routes.login(request);
		}
		if (request.url === '/api/auth/api-token/exchange' && routes.exchange) {
			return routes.exchange(request);
		}
		if (request.url === '/api/user/me') {
			return me(request);
		}
		return request.authorization ? { status: 200, data: RUNNING } : UNAUTHORIZED;
	};
}

/** An answer the API gives only when the test lets it */
function heldAnswer() {
	let give!: (reply: IFakeReply) => void;
	const reply = new Promise<IFakeReply>((resolve) => (give = resolve));
	return { reply, give };
}

/** Lets everything that can run now run: a tool that waits for nothing has answered by then */
async function turns(): Promise<void> {
	for (let turn = 0; turn < 20; turn++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

interface IStartedServer {
	server: ExtendedMcpServer;
	apiClient: GauzyApiClient;
	authManager: AuthManager;
	runWithAuthKey: typeof RunWithAuthKey;
}

/** Starts the server as a deployment does: it signs in at once, and this does not wait for the answer */
function startServer(): IStartedServer {
	let started: IStartedServer;
	jest.isolateModules(() => {
		started = {
			apiClient: require('./common/api-client').apiClient,
			authManager: require('./common/auth-manager').authManager,
			runWithAuthKey: require('./common/auth-context').runWithAuthKey,
			server: require('./mcp-server').createMcpServer().server
		};
	});
	return started;
}

/** Waits for the sign-in in flight to end, whatever it gives */
async function signInEnded(authManager: AuthManager): Promise<void> {
	while (authManager.getAuthStatus().isLoginInProgress) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

/** Starts the server and waits for the sign-in it starts with to end */
async function startServerSignedIn(): Promise<IStartedServer> {
	const started = startServer();
	await signInEnded(started.authManager);
	return started;
}

/** Connects an SDK client to the server over an SDK transport, the way a stdio client reaches it */
async function overSdkTransport(server: ExtendedMcpServer, use: (client: SdkClient) => Promise<void>): Promise<void> {
	const { Client } = jest.requireActual('@modelcontextprotocol/sdk/client/index.js');
	const { InMemoryTransport } = jest.requireActual('@modelcontextprotocol/sdk/inMemory.js');
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client: SdkClient = new Client({ name: 'sign-in-spec-client', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	try {
		await use(client);
	} finally {
		await client.close();
		await server.close();
	}
}

/** What a tool answered, read the same way whichever transport called it: its text, or why it failed */
interface IToolOutcome {
	text: string;
	hasFailed: boolean;
}

interface IToolAnswer {
	content?: { type: string; text?: string }[];
	isError?: boolean;
}

const textOf = (answer: IToolAnswer) => (answer.content ?? []).map((part) => part.text ?? '').join('\n');

/** Calls `timer_status` as the HTTP and WebSocket transports do */
const callTimerStatus = (server: ExtendedMcpServer): Promise<IToolOutcome> =>
	server.invokeTool('timer_status', {}).then(
		(answer) => ({ text: textOf(answer as IToolAnswer), hasFailed: false }),
		(error: Error) => ({ text: error.message, hasFailed: true })
	);

/** Whether the call has an answer yet, however it ends */
function answered(call: Promise<unknown>): () => boolean {
	let hasAnswered = false;
	void call.then(
		() => (hasAnswered = true),
		() => (hasAnswered = true)
	);
	return () => hasAnswered;
}

describe('Gauzy MCP server: a tool called while a sign-in is in flight', () => {
	beforeEach(() => {
		mockEnvironment.apiTimeout = 1000;
		mockEnvironment.auth = { autoLogin: true, email: OPERATOR.email, password: OPERATOR.password, apiToken: '' };
		mockRequests.length = 0;
	});

	describe('a tool that reads the organization before it sends anything', () => {
		it('is held for the sign-in the server starts with, and then acts for its tenant and organization', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server } = startServer();

			const call = callTimerStatus(server);
			const hasAnswered = answered(call);
			await turns();
			expect(hasAnswered()).toBe(false);

			const token = accessToken('operator');
			signIn.give(signedIn(token));

			expect(await call).toEqual({ text: JSON.stringify(RUNNING, null, 2), hasFailed: false });
			expect(callsTo(TIMER_STATUS).map((request) => request.params)).toEqual([OPERATOR_SCOPE]);
			expect(callsTo(TIMER_STATUS).map((request) => request.authorization)).toEqual([`Bearer ${token}`]);
		});

		it('is held the same way over an SDK transport, as stdio is', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server } = startServer();

			await overSdkTransport(server, async (client) => {
				const call = client.callTool({ name: 'timer_status', arguments: {} });
				const hasAnswered = answered(call);
				await turns();
				expect(hasAnswered()).toBe(false);

				signIn.give(signedIn(accessToken('operator')));
				const answer = (await call) as IToolAnswer;

				expect(answer.isError).toBeFalsy();
				expect(textOf(answer)).toBe(JSON.stringify(RUNNING, null, 2));
				expect(callsTo(TIMER_STATUS).map((request) => request.params)).toEqual([OPERATOR_SCOPE]);
			});
		});

		it('does not run once the sign-in has ended when its client cancelled the call meanwhile', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server, authManager } = startServer();

			await overSdkTransport(server, async (client) => {
				const cancel = new AbortController();
				const call = client.callTool({ name: 'timer_status', arguments: {} }, undefined, {
					signal: cancel.signal
				});
				const hasAnswered = answered(call);
				await turns();
				expect(hasAnswered()).toBe(false);

				// The client gives up on the call and tells the server so
				cancel.abort();
				await turns();
				signIn.give(signedIn(accessToken('operator')));
				await signInEnded(authManager);
				await turns();

				expect(callsTo(TIMER_STATUS)).toHaveLength(0);
			});
		});

		it('does not run once the sign-in has ended when the signal its transport gave was aborted meanwhile', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server, authManager } = startServer();
			// The HTTP and WebSocket transports abort it when the caller cancels the call or goes away
			const cancel = new AbortController();

			const call = server.invokeTool('timer_status', {}, { signal: cancel.signal }).then(
				(answer) => ({ text: textOf(answer as IToolAnswer), hasFailed: false }),
				(error: Error) => ({ text: error.message, hasFailed: true })
			);
			await turns();
			cancel.abort();
			signIn.give(signedIn(accessToken('operator')));
			await signInEnded(authManager);

			expect(await call).toEqual({
				text: 'The tool call was cancelled while the server was signing in',
				hasFailed: true
			});
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);
		});

		it('stops waiting for the sign-in as soon as the signal its transport gave is aborted', async () => {
			// A wait far longer than this test: only the cancel can end it
			mockEnvironment.apiTimeout = 60_000;
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server, authManager } = startServer();
			const cancel = new AbortController();

			const call = server.invokeTool('timer_status', {}, { signal: cancel.signal }).then(
				(answer) => ({ text: textOf(answer as IToolAnswer), hasFailed: false }),
				(error: Error) => ({ text: error.message, hasFailed: true })
			);
			const hasAnswered = answered(call);
			await turns();
			expect(hasAnswered()).toBe(false);

			cancel.abort();
			await turns();
			const hasAnsweredOnceCancelled = hasAnswered();
			const signInStillInFlight = authManager.getAuthStatus().isLoginInProgress;
			signIn.give(signedIn(accessToken('operator')));
			await signInEnded(authManager);

			expect({ hasAnsweredOnceCancelled, signInStillInFlight }).toEqual({
				hasAnsweredOnceCancelled: true,
				signInStillInFlight: true
			});
			expect(await call).toEqual({
				text: 'The tool call was cancelled while the server was signing in',
				hasFailed: true
			});
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);
		});

		it('does not wait for the sign-in when the signal its transport gave is aborted already', async () => {
			mockEnvironment.apiTimeout = 60_000;
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server, authManager } = startServer();
			const cancel = new AbortController();
			cancel.abort();

			const call = server.invokeTool('timer_status', {}, { signal: cancel.signal }).then(
				(answer) => ({ text: textOf(answer as IToolAnswer), hasFailed: false }),
				(error: Error) => ({ text: error.message, hasFailed: true })
			);
			const hasAnswered = answered(call);
			await turns();
			const hasAnsweredDuringTheSignIn = hasAnswered();
			signIn.give(signedIn(accessToken('operator')));
			await signInEnded(authManager);

			expect(hasAnsweredDuringTheSignIn).toBe(true);
			expect(await call).toEqual({
				text: 'The tool call was cancelled while the server was signing in',
				hasFailed: true
			});
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);
		});

		it('leaves no listener on the signal of a call that waited for the sign-in and ran', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server } = startServer();
			const { signal } = new AbortController();

			const call = server.invokeTool('timer_status', {}, { signal });
			await turns();
			signIn.give(signedIn(accessToken('operator')));
			await call;
			// And a call made once the server is signed in, which does not wait
			await server.invokeTool('timer_status', {}, { signal });

			expect(callsTo(TIMER_STATUS)).toHaveLength(2);
			expect(getEventListeners(signal, 'abort')).toEqual([]);
		});

		it('is held when a request may take longer than a timer counts', async () => {
			mockEnvironment.apiTimeout = 2 ** 32;
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server } = startServer();

			const call = callTimerStatus(server);
			const hasAnswered = answered(call);
			// Without a cap on its delay, the timer of the wait would fire after a millisecond
			await new Promise((resolve) => setTimeout(resolve, 25));
			await turns();
			expect(hasAnswered()).toBe(false);

			signIn.give(signedIn(accessToken('operator')));

			expect(await call).toEqual({ text: JSON.stringify(RUNNING, null, 2), hasFailed: false });
		});

		it('is held the same way for a sign-in with GAUZY_API_TOKEN', async () => {
			mockEnvironment.auth = { autoLogin: true, email: '', password: '', apiToken: API_TOKEN };
			const exchange = heldAnswer();
			serve({ exchange: () => exchange.reply });
			const { server } = startServer();

			const call = callTimerStatus(server);
			const hasAnswered = answered(call);
			await turns();
			expect(hasAnswered()).toBe(false);

			exchange.give({ status: 200, data: { token: accessToken('exchanged') } });

			expect(await call).toEqual({ text: JSON.stringify(RUNNING, null, 2), hasFailed: false });
			expect(callsTo(TIMER_STATUS).map((request) => request.params)).toEqual([OPERATOR_SCOPE]);
		});

		it('CONTROL: answers at once when the server is signed in', async () => {
			serve({ login: () => signedIn(accessToken('operator')) });
			const { server } = await startServerSignedIn();

			expect(await callTimerStatus(server)).toEqual({ text: JSON.stringify(RUNNING, null, 2), hasFailed: false });
			expect(callsTo(TIMER_STATUS).map((request) => request.params)).toEqual([OPERATOR_SCOPE]);
		});
	});

	describe('a sign-in that gives no session', () => {
		it('holds the tool until the sign-in has failed, and then answers with why it failed', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server } = startServer();

			const call = callTimerStatus(server);
			const hasAnswered = answered(call);
			await turns();
			expect(hasAnswered()).toBe(false);

			signIn.give(UNAUTHORIZED);
			const outcome = await call;

			expect(outcome.hasFailed).toBe(true);
			expect(outcome.text).toContain(EMAIL_SIGN_IN_FAILED);
			expect(outcome.text).toContain('Request failed with status code 401: Unauthorized');
			expect(outcome.text).not.toContain(NO_ORGANIZATION);
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);
		});

		it('answers with why GAUZY_API_TOKEN gave no session, without the token', async () => {
			mockEnvironment.auth = { autoLogin: true, email: '', password: '', apiToken: API_TOKEN };
			serve({ exchange: () => UNAUTHORIZED });
			const { server } = await startServerSignedIn();

			const outcome = await callTimerStatus(server);

			expect(outcome.hasFailed).toBe(true);
			expect(outcome.text).toContain(API_TOKEN_REFUSED);
			expect(outcome.text).not.toContain(NO_ORGANIZATION);
			expect(outcome.text).not.toContain(API_TOKEN);
		});

		it('takes the password out of a reason that quotes it', async () => {
			// An API that repeats the password it refuses
			serve({
				login: () => ({
					status: 401,
					data: { statusCode: 401, message: `No account for ${OPERATOR.email} with ${OPERATOR.password}` }
				})
			});
			const { server } = await startServerSignedIn();

			const outcome = await callTimerStatus(server);

			expect(outcome.text).toContain(`No account for ${OPERATOR.email} with [REDACTED]`);
			expect(outcome.text).not.toContain(OPERATOR.password);
		});

		it('gives that reason in every tool that needs the sign-in', async () => {
			serve({ login: () => UNAUTHORIZED });
			const { server } = await startServerSignedIn();

			// Every tool in turn, with the arguments it requires. The tools that sign in or out are left out: they
			// change the reason the others give.
			const signsInOrOut = ['login', 'logout', 'refresh_auth_token', 'test_api_connection'];
			const outcomes: { name: string; outcome: string }[] = [];
			for (const tool of await server.listTools()) {
				if (signsInOrOut.includes(tool.name)) {
					continue;
				}
				const outcome = await server
					.invokeTool(tool.name, sampleArgumentsOf(tool.inputSchema as IJsonSchema))
					.then(
						(answer) => textOf(answer as IToolAnswer),
						(error: Error) => error.message
					);
				outcomes.push({ name: tool.name, outcome });
			}

			const askingToLogIn = outcomes.filter(({ outcome }) => /ensure you are logged in/i.test(outcome));
			expect(askingToLogIn.map(({ name }) => name)).toEqual([]);
			// Every other tool stops before any request, or sends one the API client refuses, and gives the reason
			const withoutTheReason = outcomes
				.filter(
					({ name, outcome }) => !(name in GIVES_NO_SIGN_IN_REASON) && !outcome.includes(EMAIL_SIGN_IN_FAILED)
				)
				.map(({ name, outcome }) => `${name}: ${outcome.slice(0, 160)}`);
			expect(withoutTheReason).toEqual([]);
			// A tool left out that gives the reason after all is taken off the list
			const leftOutButGivingIt = outcomes
				.filter(
					({ name, outcome }) => name in GIVES_NO_SIGN_IN_REASON && outcome.includes(EMAIL_SIGN_IN_FAILED)
				)
				.map(({ name }) => name);
			expect(leftOutButGivingIt).toEqual([]);
		});

		it('CONTROL: keeps the wording when the sign-in succeeded but gave no organization', async () => {
			serve({ login: () => signedIn(accessToken('operator')) });
			const api = mockServer;
			// The signed-in user is no employee of any organization
			mockServer = (request) =>
				request.url === '/api/user/me'
					? { status: 200, data: { id: 'user-1', tenantId: 'tenant-1' } }
					: api(request);
			const { server } = await startServerSignedIn();

			expect(await callTimerStatus(server)).toEqual({
				text: 'Failed to fetch timer status: Tenant ID and Organization ID not available. Please ensure you are logged in and have an organization.',
				hasFailed: true
			});
		});

		it('holds the tool no longer than a request may take when the sign-in does not end', async () => {
			mockEnvironment.apiTimeout = 60;
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server } = startServer();
			const calledAt = Date.now();

			const outcome = await callTimerStatus(server);

			expect(Date.now() - calledAt).toBeGreaterThanOrEqual(50);
			expect(outcome.hasFailed).toBe(true);
			expect(outcome.text).toContain(NO_ORGANIZATION);

			signIn.give(UNAUTHORIZED);
			await turns();
		});
	});

	describe('over HTTP and WebSocket', () => {
		it('holds a caller on this machine without a login of its own, which acts as the auto-login account', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server, runWithAuthKey } = startServer();

			const call = runWithAuthKey('session-local', () => callTimerStatus(server), { sharesAutoLogin: true });
			const hasAnswered = answered(call);
			await turns();
			expect(hasAnswered()).toBe(false);

			signIn.give(signedIn(accessToken('operator')));

			expect(await call).toEqual({ text: JSON.stringify(RUNNING, null, 2), hasFailed: false });
			expect(callsTo(TIMER_STATUS).map((request) => request.params)).toEqual([OPERATOR_SCOPE]);
		});

		it('CONTROL: does not hold a caller from elsewhere, which never acts as that account', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { server, runWithAuthKey } = startServer();

			const outcome = await runWithAuthKey('session-remote', () => callTimerStatus(server), {
				sharesAutoLogin: false
			});

			expect(outcome.hasFailed).toBe(true);
			expect(outcome.text).toContain(NO_ORGANIZATION);
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);

			signIn.give(UNAUTHORIZED);
			await turns();
		});

		it("holds a session for its own sign-in in flight, and then acts for that login's organization", async () => {
			const linaSignIn = heldAnswer();
			serve({
				login: (request) =>
					request.body?.email === LINA.email ? linaSignIn.reply : signedIn(accessToken('operator'))
			});
			const { server, apiClient, runWithAuthKey } = await startServerSignedIn();

			const call = runWithAuthKey(
				'session-lina',
				() => {
					void apiClient.login(LINA.email, LINA.password);
					return callTimerStatus(server);
				},
				{ sharesAutoLogin: true }
			);
			const hasAnswered = answered(call);
			await turns();
			expect(hasAnswered()).toBe(false);

			linaSignIn.give(signedIn(accessToken('lina')));

			expect(await call).toEqual({ text: JSON.stringify(RUNNING, null, 2), hasFailed: false });
			expect(callsTo(TIMER_STATUS).map((request) => request.params)).toEqual([LINA_SCOPE]);
		});

		it('CONTROL: does not hold a session with a login of its own for the sign-in of the auto-login account', async () => {
			const operatorSignIn = heldAnswer();
			serve({
				login: (request) =>
					request.body?.email === LINA.email ? signedIn(accessToken('lina')) : operatorSignIn.reply
			});
			const { server, apiClient, runWithAuthKey } = startServer();

			const outcome = await runWithAuthKey(
				'session-lina',
				async () => {
					await apiClient.login(LINA.email, LINA.password);
					return callTimerStatus(server);
				},
				{ sharesAutoLogin: true }
			);

			expect(outcome).toEqual({ text: JSON.stringify(RUNNING, null, 2), hasFailed: false });
			expect(callsTo(TIMER_STATUS).map((request) => request.params)).toEqual([LINA_SCOPE]);

			operatorSignIn.give(signedIn(accessToken('operator')));
			await turns();
		});

		it('gives a caller on this machine that logged out of its own login no reason of GAUZY_API_TOKEN', async () => {
			mockEnvironment.auth = { autoLogin: true, email: '', password: '', apiToken: API_TOKEN };
			serve({ exchange: () => UNAUTHORIZED, login: () => signedIn(accessToken('lina')) });
			const { server, apiClient, authManager, runWithAuthKey } = await startServerSignedIn();

			const outcome = await runWithAuthKey(
				'session-lina',
				async () => {
					await apiClient.login(LINA.email, LINA.password);
					await authManager.logout();
					return callTimerStatus(server);
				},
				{ sharesAutoLogin: true }
			);

			// It acts with no login now, not with the server's API token: it is asked to log in, as before
			expect(outcome.hasFailed).toBe(true);
			expect(outcome.text).toContain(NO_ORGANIZATION);
			expect(outcome.text).not.toContain(API_TOKEN_REFUSED);
		});

		it('CONTROL: gives a caller on this machine without a login of its own the reason of GAUZY_API_TOKEN', async () => {
			mockEnvironment.auth = { autoLogin: true, email: '', password: '', apiToken: API_TOKEN };
			serve({ exchange: () => UNAUTHORIZED });
			const { server, runWithAuthKey } = await startServerSignedIn();

			const outcome = await runWithAuthKey('session-local', () => callTimerStatus(server), {
				sharesAutoLogin: true
			});

			expect(outcome.hasFailed).toBe(true);
			expect(outcome.text).toContain(API_TOKEN_REFUSED);
			expect(outcome.text).not.toContain(NO_ORGANIZATION);
		});
	});
});
