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

/** Waits until `holds` does, for two seconds at most */
async function until(holds: () => boolean): Promise<void> {
	const deadline = Date.now() + 2000;
	while (!holds() && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

describe('HttpTransport — a tool call its caller cancels or leaves, started on a local port', () => {
	const savedAuthEnabled = process.env['MCP_AUTH_ENABLED'];
	let transport: HttpTransportClass;
	let calls: IHeldCall[];
	let port: number;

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
		// Callers on this machine, as the loopback desktop mode allows: no OAuth server is asked about their token
		process.env['MCP_AUTH_ENABLED'] = 'false';
		calls = [];
		const invokeTool = jest.fn(
			(_name: string, _args: Record<string, unknown>, options?: { signal?: AbortSignal }) =>
				new Promise((answer) => calls.push({ signal: options?.signal, answer }))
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
});
