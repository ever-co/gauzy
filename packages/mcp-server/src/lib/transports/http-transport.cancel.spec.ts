import { ClientRequest, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { HttpTransport as HttpTransportClass } from './http-transport';

/**
 * The HTTP transport gave a tool call no cancel signal: `invokeTool` made one that nothing aborted, so a call held for
 * the sign-in in flight, or in progress, whose client cancelled it or went away still ran to its end, and a
 * `notifications/cancelled` was refused as an "Invalid Request". The call's signal is now the transport's: aborted
 * when the caller cancels the call (`notifications/cancelled` naming its id, from the same session, OAuth subject or,
 * without either, address), when the request's connection closes before its answer, and when its session is deleted.
 *
 * The transport runs on a local port, over a stand-in for the MCP server; the Gauzy API is a stand-in too.
 */

const mockEnvironment = {
	production: false,
	envName: 'test',
	nodeEnv: 'test',
	mcpAppName: 'Gauzy MCP Server',
	appId: 'co.gauzy.mcp-server',
	baseUrl: 'http://api.test',
	apiTimeout: 1000,
	debug: false,
	auth: { autoLogin: true, email: 'operator@example.com', password: 'operator-password', apiToken: '' }
};
jest.mock('../environments/environment', () => ({ environment: mockEnvironment }));

// What the transport writes to the log is not what these tests read
jest.mock('@nestjs/common', () => {
	class SilentLogger {
		log = () => undefined;
		warn = () => undefined;
		error = () => undefined;
		debug = () => undefined;
	}
	return { ...jest.requireActual('@nestjs/common'), Logger: SilentLogger };
});

/** The Gauzy API: the server signs in as the operator, whose session the HTTP sessions here are */
async function mockAdapter(config: any) {
	const accessToken = [
		Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
		Buffer.from(JSON.stringify({ sub: 'operator', exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
			'base64url'
		),
		'signature'
	].join('.');
	const replies: Record<string, unknown> = {
		'/api/auth/login': { token: accessToken, refresh_token: 'refresh-1', user: { id: 'user-1' } },
		'/api/user/me': { id: 'user-1', tenantId: 'tenant-1', employee: { organizationId: 'organization-1' } }
	};
	return { data: replies[config.url], status: 200, statusText: '', headers: {}, config, request: {} };
}

jest.mock('axios', () => {
	const actual = jest.requireActual('axios');
	const create = (config: Record<string, unknown>) => actual.default.create({ ...config, adapter: mockAdapter });
	return { ...actual, __esModule: true, default: { ...actual.default, create } };
});

/** A tool call the stand-in server holds until the test answers it */
interface IHeldCall {
	signal?: AbortSignal;
	answer: (result: unknown) => void;
	fail: (error: Error) => void;
}

const toolCall = (id: number | string) => ({
	jsonrpc: '2.0',
	id,
	method: 'tools/call',
	params: { name: 'timer_status', arguments: {} }
});

const cancellation = (requestId: number | string) => ({
	jsonrpc: '2.0',
	method: 'notifications/cancelled',
	params: { requestId, reason: 'The person stopped waiting' }
});

/** A request with a token: the CSRF check lets it through; no OAuth server checks the token in these tests */
const WITH_TOKEN = { Authorization: 'Bearer spec-token' };

interface ISent {
	answer: Promise<{ status: number; body: any }>;
	request: ClientRequest;
}

/** What the OAuth server answers about a token, in the tests that have it checked */
const VALID_TOKEN = { valid: true, scopes: ['mcp.read'], subject: 'person-1', clientId: 'client-1' };

/** Waits until `holds` does, for two seconds at most */
async function until(holds: () => boolean, ms = 2000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!holds() && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe('HttpTransport — a tool call its caller cancels or leaves, started on a local port', () => {
	const savedAuthEnabled = process.env['MCP_AUTH_ENABLED'];
	let transport: HttpTransportClass;
	let calls: IHeldCall[];
	let port: number;
	/** Whether the transport has bearer tokens checked (MCP_AUTH_ENABLED), by `validateToken` in place of an OAuth server */
	let checksTokens = false;
	let validateToken: jest.Mock;

	/** How many connections the transport holds open */
	const openConnections = (): Promise<number> =>
		new Promise((resolve, reject) =>
			(transport as unknown as { httpServer: import('node:http').Server }).httpServer.getConnections(
				(error, count) => (error ? reject(error) : resolve(count))
			)
		);

	/** Sends a request from this machine, as a local client does */
	function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): ISent {
		const payload = body === undefined ? '' : JSON.stringify(body);
		let request!: ClientRequest;
		const answer = new Promise<{ status: number; body: any }>((resolve, reject) => {
			request = httpRequest(
				{
					host: '127.0.0.1',
					port,
					path,
					method,
					headers: {
						'Content-Type': 'application/json',
						'Content-Length': Buffer.byteLength(payload),
						...headers
					}
				},
				(res) => {
					let text = '';
					res.on('data', (chunk) => (text += chunk));
					res.on('end', () =>
						resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : undefined })
					);
				}
			);
			request.on('error', reject);
			request.end(payload);
		});
		return { answer, request };
	}

	beforeAll(async () => {
		// The server signs in as it starts; the sessions created here are for that account
		const { authManager } = require('../common/auth-manager');
		require('../common/api-client');
		while (authManager.getAuthStatus().isLoginInProgress) {
			await new Promise((resolve) => setImmediate(resolve));
		}
	});

	beforeEach(async () => {
		// Callers on this machine, as the loopback desktop mode allows: no OAuth server is asked about their token,
		// unless the test has tokens checked
		process.env['MCP_AUTH_ENABLED'] = checksTokens ? 'true' : 'false';
		validateToken = jest.fn(async () => VALID_TOKEN);
		calls = [];
		const invokeTool = jest.fn(
			(_name: string, _args: Record<string, unknown>, options?: { signal?: AbortSignal }) =>
				new Promise((answer, fail) => calls.push({ signal: options?.signal, answer, fail }))
		);
		const { HttpTransport } = require('./http-transport');
		transport = new HttpTransport({
			server: { invokeTool },
			transportConfig: {
				port: 0,
				host: '127.0.0.1',
				cors: { origin: false, credentials: false },
				session: { enabled: true, cookieName: 'mcp-session' }
			}
		});
		if (checksTokens) {
			const middleware = (transport as any).authorizationMiddleware;
			middleware.validator.validateToken = validateToken;
			middleware.securityLogger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
		}
		await transport.start();
		port = (transport as unknown as { httpServer: { address(): AddressInfo } }).httpServer.address().port;
	});

	afterEach(async () => {
		// An answer for every call still held, so that the transport can stop
		calls.forEach((call) => call.answer({ content: [] }));
		await transport.stop();
		if (savedAuthEnabled === undefined) {
			delete process.env['MCP_AUTH_ENABLED'];
		} else {
			process.env['MCP_AUTH_ENABLED'] = savedAuthEnabled;
		}
	});

	/** A session of the account the server signed in with, and the headers a request of that session sends */
	async function sessionHeaders(): Promise<Record<string, string>> {
		const session = await send('POST', '/sse/session', {}).answer;
		expect(session.status).toBe(200);
		const { sessionId, csrfToken } = session.body;
		return { 'mcp-session-id': sessionId, 'mcp-csrf-token': csrfToken, Cookie: `mcp-session=${sessionId}` };
	}

	it('aborts the signal of a call its caller cancels', async () => {
		const call = send('POST', '/sse', toolCall(7), WITH_TOKEN);
		await until(() => calls.length === 1);
		const abortedBeforeCancelling = calls[0].signal?.aborted;

		const cancelled = await send('POST', '/sse', cancellation(7), WITH_TOKEN).answer;

		expect(cancelled.status).toBe(204);
		expect(calls[0].signal?.aborted).toBe(true);
		expect(abortedBeforeCancelling).toBe(false);
		calls[0].answer({ content: [] });
		await call.answer;
	});

	it('ends the request of a call its caller cancelled with no answer, though the tool answered', async () => {
		const call = send('POST', '/sse', toolCall(7), WITH_TOKEN);
		await until(() => calls.length === 1);
		await send('POST', '/sse', cancellation(7), WITH_TOKEN).answer;

		calls[0].answer({ content: [{ type: 'text', text: 'ran anyway' }] });

		expect(await call.answer).toEqual({ status: 204, body: undefined });
	});

	it('ends the request of a call its caller cancelled with no answer, though the tool failed', async () => {
		const call = send('POST', '/sse', toolCall(7), WITH_TOKEN);
		await until(() => calls.length === 1);
		await send('POST', '/sse', cancellation(7), WITH_TOKEN).answer;

		calls[0].fail(new Error('The tool call was cancelled while the server was signing in'));

		expect(await call.answer).toEqual({ status: 204, body: undefined });
	});

	it('runs a call of a session whose id only looks, in UTF-8, like one the session cancelled before it started', async () => {
		const asSession = await sessionHeaders();
		// A lone surrogate, which UTF-8 writes as the replacement character
		await send('POST', '/sse', cancellation('\ud800'), asSession).answer;

		const call = send('POST', '/sse', toolCall('\ufffd'), asSession);
		await until(() => calls.length === 1);
		calls[0]?.answer({ content: [{ type: 'text', text: 'running' }] });

		expect(await call.answer).toEqual({
			status: 200,
			body: { jsonrpc: '2.0', id: '\ufffd', result: { content: [{ type: 'text', text: 'running' }] } }
		});
	});

	it('CONTROL: does not run the call with the very id its session cancelled before it started', async () => {
		const asSession = await sessionHeaders();
		await send('POST', '/sse', cancellation('\ud800'), asSession).answer;

		const call = send('POST', '/sse', toolCall('\ud800'), asSession);
		// Time enough for the tool call to start, had it been going to
		await until(() => calls.length > 0, 300);

		expect(calls).toEqual([]);
		expect(await call.answer).toEqual({ status: 204, body: undefined });
	});

	it('runs a later call of a caller without a session that has the id of a call it cancelled before', async () => {
		// No call in progress has the id: the cancel came after its call's answer, say
		expect((await send('POST', '/sse', cancellation(5), WITH_TOKEN).answer).status).toBe(204);

		const call = send('POST', '/sse', toolCall(5), WITH_TOKEN);
		await until(() => calls.length === 1);
		calls[0]?.answer({ content: [{ type: 'text', text: 'running' }] });

		expect(await call.answer).toEqual({
			status: 200,
			body: { jsonrpc: '2.0', id: 5, result: { content: [{ type: 'text', text: 'running' }] } }
		});
	});

	it('stops hearing of the sessions deleted when it fails to start', async () => {
		const { HttpTransport } = require('./http-transport');
		const { sessionManager } = require('../session');
		const listeners = (sessionManager as any).deletionListeners.size;
		const second = new HttpTransport({
			server: { invokeTool: jest.fn() },
			transportConfig: {
				port: 0,
				host: '127.0.0.1',
				cors: { origin: false, credentials: false },
				session: { enabled: true, cookieName: 'mcp-session' }
			}
		});
		// It fails as it starts, after it began to hear of deleted sessions
		const initialize = jest
			.spyOn(sessionManager, 'initialize')
			.mockRejectedValueOnce(new Error('The session manager did not start'));

		await expect(second.start()).rejects.toThrow('The session manager did not start');

		initialize.mockRestore();
		expect((sessionManager as any).deletionListeners.size).toBe(listeners);
	});

	it("aborts the signal of a session's call in progress when its user logs out", async () => {
		const asSession = await sessionHeaders();
		const sessionId = asSession['mcp-session-id'];
		const call = send('POST', '/sse', toolCall(9), asSession);
		await until(() => calls.length === 1);
		const abortedBeforeLoggingOut = calls[0].signal?.aborted;

		// What the logout tool does with the sessions of the user it signs out
		const { sessionManager } = require('../session');
		const deleted = sessionManager.invalidateUserSessions(sessionManager.getSession(sessionId).userId);

		expect(deleted).toBeGreaterThanOrEqual(1);
		expect(calls[0].signal?.aborted).toBe(true);
		expect(abortedBeforeLoggingOut).toBe(false);
		// Its session was deleted, not the call cancelled: the call is answered as before
		calls[0].fail(new Error('The session was deleted'));
		expect((await call.answer).body.error).toMatchObject({ code: -32603 });
	});

	it('CONTROL: keeps a call running when another user logs out', async () => {
		const asSession = await sessionHeaders();
		const call = send('POST', '/sse', toolCall(9), asSession);
		await until(() => calls.length === 1);

		const { sessionManager } = require('../session');
		sessionManager.invalidateUserSessions('someone-else');
		calls[0].answer({ content: [{ type: 'text', text: 'running' }] });

		expect(await call.answer).toEqual({
			status: 200,
			body: { jsonrpc: '2.0', id: 9, result: { content: [{ type: 'text', text: 'running' }] } }
		});
		expect(calls[0].signal?.aborted).toBe(false);
	});

	it('aborts the signal of a call in progress when its caller goes away', async () => {
		const call = send('POST', '/sse', toolCall(8), WITH_TOKEN);
		call.answer.catch(() => undefined);
		await until(() => calls.length === 1);
		const abortedBeforeLeaving = calls[0].signal?.aborted;

		call.request.destroy();
		await until(() => !!calls[0].signal?.aborted);

		expect(calls[0].signal?.aborted).toBe(true);
		expect(abortedBeforeLeaving).toBe(false);
	});

	it("aborts the signal of a session's call in progress when the session is deleted", async () => {
		const session = await send('POST', '/sse/session', {}).answer;
		expect(session.status).toBe(200);
		const { sessionId, csrfToken } = session.body;
		const asSession = {
			'mcp-session-id': sessionId,
			'mcp-csrf-token': csrfToken,
			Cookie: `mcp-session=${sessionId}`
		};
		const call = send('POST', '/sse', toolCall(9), asSession);
		await until(() => calls.length === 1);
		const abortedBeforeDeleting = calls[0].signal?.aborted;

		const deleted = await send('DELETE', `/sse/session/${sessionId}`, undefined, asSession).answer;

		expect(deleted.status).toBe(204);
		expect(calls[0].signal?.aborted).toBe(true);
		expect(abortedBeforeDeleting).toBe(false);
		calls[0].answer({ content: [] });
		await call.answer;
	});

	it('CONTROL: answers a call that another caller tried to cancel with the same id', async () => {
		const session = (await send('POST', '/sse/session', {}).answer).body;
		const asSession = {
			'mcp-session-id': session.sessionId,
			'mcp-csrf-token': session.csrfToken,
			Cookie: `mcp-session=${session.sessionId}`
		};
		const call = send('POST', '/sse', toolCall(5), asSession);
		await until(() => calls.length === 1);

		// The same id, from a caller without that session
		await send('POST', '/sse', cancellation(5), WITH_TOKEN).answer;
		calls[0].answer({ content: [{ type: 'text', text: 'running' }] });

		expect(await call.answer).toEqual({
			status: 200,
			body: { jsonrpc: '2.0', id: 5, result: { content: [{ type: 'text', text: 'running' }] } }
		});
		expect(calls[0].signal?.aborted).not.toBe(true);
	});

	describe('with its bearer token checked by the OAuth server', () => {
		beforeAll(() => (checksTokens = true));
		afterAll(() => (checksTokens = false));

		/** The token check waits until the test lets it answer */
		function holdTheCheck(): () => void {
			let pass!: (validation: unknown) => void;
			validateToken.mockImplementationOnce(() => new Promise((resolve) => (pass = resolve)));
			return () => pass(VALID_TOKEN);
		}

		it('does not run a call whose caller left while its token was being checked', async () => {
			const answerTheCheck = holdTheCheck();
			const call = send('POST', '/sse', toolCall(4), WITH_TOKEN);
			call.answer.catch(() => undefined);
			await until(() => validateToken.mock.calls.length === 1);

			call.request.destroy();
			// Until the transport has seen the connection close
			let stillOpen = await openConnections();
			for (let tries = 0; stillOpen > 0 && tries < 400; tries++) {
				await new Promise((resolve) => setTimeout(resolve, 5));
				stillOpen = await openConnections();
			}
			answerTheCheck();
			// Time enough for the tool call to start, had it been going to
			await until(() => calls.length > 0, 300);

			expect(stillOpen).toBe(0);
			expect(calls).toEqual([]);
		});

		it('CONTROL: runs the call once its token was checked, when its caller stayed', async () => {
			const answerTheCheck = holdTheCheck();
			const call = send('POST', '/sse', toolCall(4), WITH_TOKEN);
			await until(() => validateToken.mock.calls.length === 1);

			answerTheCheck();
			await until(() => calls.length === 1);
			calls[0].answer({ content: [{ type: 'text', text: 'running' }] });

			expect(await call.answer).toEqual({
				status: 200,
				body: { jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text: 'running' }] } }
			});
			expect(calls[0].signal?.aborted).toBe(false);
		});

		it('does not run a call whose session was deleted while its token was being checked', async () => {
			const asSession = await sessionHeaders();
			const answerTheCheck = holdTheCheck();
			const call = send('POST', '/sse', toolCall(6), { ...asSession, ...WITH_TOKEN });
			call.answer.catch(() => undefined);
			await until(() => validateToken.mock.calls.length === 1);

			const deleted = await send('DELETE', `/sse/session/${asSession['mcp-session-id']}`, undefined, asSession)
				.answer;
			answerTheCheck();
			// Time enough for the tool call to start, had it been going to
			await until(() => calls.length > 0, 300);

			expect(deleted.status).toBe(204);
			expect(calls).toEqual([]);
		});

		it("CONTROL: runs a session's call once its token was checked, when the session stayed", async () => {
			const asSession = await sessionHeaders();
			const answerTheCheck = holdTheCheck();
			const call = send('POST', '/sse', toolCall(6), { ...asSession, ...WITH_TOKEN });
			await until(() => validateToken.mock.calls.length === 1);

			answerTheCheck();
			await until(() => calls.length === 1);
			calls[0].answer({ content: [{ type: 'text', text: 'running' }] });

			expect(await call.answer).toEqual({
				status: 200,
				body: { jsonrpc: '2.0', id: 6, result: { content: [{ type: 'text', text: 'running' }] } }
			});
			expect(calls[0].signal?.aborted).toBe(false);
		});

		it('does not run a call its caller cancelled while its token was being checked', async () => {
			const asSession = { ...(await sessionHeaders()), ...WITH_TOKEN };
			const answerTheCheck = holdTheCheck();
			const call = send('POST', '/sse', toolCall(4), asSession);
			await until(() => validateToken.mock.calls.length === 1);

			const cancelled = await send('POST', '/sse', cancellation(4), asSession).answer;
			answerTheCheck();
			// Time enough for the tool call to start, had it been going to
			await until(() => calls.length > 0, 300);

			expect(cancelled.status).toBe(204);
			expect(calls).toEqual([]);
			expect(await call.answer).toEqual({ status: 204, body: undefined });
		});

		it('CONTROL: runs a call while its token was being checked when another call was cancelled', async () => {
			const asSession = { ...(await sessionHeaders()), ...WITH_TOKEN };
			const answerTheCheck = holdTheCheck();
			const call = send('POST', '/sse', toolCall(4), asSession);
			await until(() => validateToken.mock.calls.length === 1);

			await send('POST', '/sse', cancellation(99), asSession).answer;
			answerTheCheck();
			await until(() => calls.length === 1);
			calls[0].answer({ content: [{ type: 'text', text: 'running' }] });

			expect(await call.answer).toEqual({
				status: 200,
				body: { jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text: 'running' }] } }
			});
			expect(calls[0].signal?.aborted).toBe(false);
		});

		// The call whose server does not stop is the CONTROL above: "runs the call once its token was checked"
		it('does not run a call whose server began to stop while its token was being checked', async () => {
			const answerTheCheck = holdTheCheck();
			const call = send('POST', '/sse', toolCall(8), WITH_TOKEN);
			await until(() => validateToken.mock.calls.length === 1);

			const stopped = transport.stop();
			answerTheCheck();
			// Time enough for the tool call to start, had it been going to
			await until(() => calls.length > 0, 300);
			const ranTools = calls.length;
			// A call that ran anyway is answered, so that the server can stop
			calls.forEach((held) => held.answer({ content: [] }));
			const answer = await call.answer;
			await stopped;

			expect(ranTools).toBe(0);
			// It was not cancelled: it is answered with why it did not run
			expect(answer.body.error).toMatchObject({
				code: -32603,
				data: 'The tool call was cancelled before it started'
			});
		});

		it('ends with no answer a call its caller cancelled during its token check, though the server stopped then', async () => {
			const asSession = { ...(await sessionHeaders()), ...WITH_TOKEN };
			const answerTheCheck = holdTheCheck();
			const call = send('POST', '/sse', toolCall(8), asSession);
			await until(() => validateToken.mock.calls.length === 1);

			await send('POST', '/sse', cancellation(8), asSession).answer;
			const stopped = transport.stop();
			answerTheCheck();
			await until(() => calls.length > 0, 300);
			const ranTools = calls.length;
			calls.forEach((held) => held.answer({ content: [] }));
			const answer = await call.answer;
			await stopped;

			expect(ranTools).toBe(0);
			expect(answer).toEqual({ status: 204, body: undefined });
		});
	});
});

describe('HttpTransport — the cancels it keeps for calls that have not started', () => {
	/** A transport built without its constructor: only its record of calls and cancels */
	function transportKeepingCancels() {
		const { HttpTransport } = require('./http-transport');
		const transport = Object.create(HttpTransport.prototype);
		Object.assign(transport, {
			transportConfig: { trustedProxies: [] },
			callsInFlight: new Map(),
			earlyCancels: new Map()
		});
		return transport;
	}
	const fromSession = { userContext: { sessionId: 'session-1' } };
	/** Callers without a session: one with an OAuth token, one known by its address only */
	const fromOAuthClient = { tokenInfo: { subject: 'person-1', clientId: 'client-1' }, headers: {} };
	const fromAddress = { ip: '127.0.0.1', app: { get: () => () => false }, get: () => undefined, socket: {}, headers: {} };

	afterEach(() => jest.restoreAllMocks());

	it('keeps at most a thousand, the latest', () => {
		const transport = transportKeepingCancels();

		for (let id = 1; id <= 1500; id++) {
			transport.cancelCall(fromSession, { requestId: id });
		}

		const kept: string[] = [...transport.earlyCancels.keys()];
		expect(kept).toHaveLength(1000);
		expect(kept[0]).toBe(transport.earlyCancelKeyOf(fromSession, 501));
		expect(kept[999]).toBe(transport.earlyCancelKeyOf(fromSession, 1500));
	});

	it('keeps a key of the same size however long the id, and tells the id 1 from the id "1"', () => {
		const transport = transportKeepingCancels();

		transport.cancelCall(fromSession, { requestId: 'x'.repeat(900_000) });
		transport.cancelCall(fromSession, { requestId: 1 });
		transport.cancelCall(fromSession, { requestId: '1' });

		const kept: string[] = [...transport.earlyCancels.keys()];
		expect(kept.map((key) => key.length)).toEqual([64, 64, 64]);
		expect(new Set(kept).size).toBe(3);
	});

	it('keeps none for a caller without a session, which may use an id again', () => {
		const transport = transportKeepingCancels();

		transport.cancelCall(fromOAuthClient, { requestId: 1 });
		transport.cancelCall(fromAddress, { requestId: 2 });

		expect(transport.earlyCancels.size).toBe(0);
	});

	it('forgets them after a minute', () => {
		const transport = transportKeepingCancels();
		const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
		transport.cancelCall(fromSession, { requestId: 1 });
		transport.cancelCall(fromSession, { requestId: 2 });

		now.mockReturnValue(1_000_000 + 60_001);
		transport.cancelCall(fromSession, { requestId: 3 });

		expect([...transport.earlyCancels.keys()]).toEqual([transport.earlyCancelKeyOf(fromSession, 3)]);
	});

	it('forgets them after a minute when a call starts, without another cancel', () => {
		const transport = transportKeepingCancels();
		const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
		transport.cancelCall(fromSession, { requestId: 1 });
		transport.cancelCall(fromSession, { requestId: 2 });

		now.mockReturnValue(1_000_000 + 60_001);

		expect(transport.takeEarlyCancel(fromSession, 7)).toBe(false);
		expect(transport.earlyCancels.size).toBe(0);
	});
});
