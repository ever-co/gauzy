import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { HttpTransport as HttpTransportClass } from '../transports/http-transport';
import type { SessionManager } from './session-manager';

/**
 * The server signs in as it starts (GAUZY_AUTO_LOGIN) and does not wait for the answer. A session for that account,
 * asked for meanwhile (`POST /sse/session` from this machine, or `createSession` with `autoAuthenticate`), found no
 * signed-in user yet and was refused with "User ID is required to create a session", though the same request a few
 * seconds later worked. It now waits for the sign-in in flight, for as long as a request may take.
 */

// The first test compiles the HTTP transport
jest.setTimeout(60000);

const OPERATOR = { email: 'operator@example.com', password: 'operator-password' };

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
jest.mock('../environments/environment', () => ({ environment: mockEnvironment }));

// What the session routes write to the log is not what these tests read
jest.mock('@nestjs/common', () => {
	class SilentLogger {
		log = () => undefined;
		warn = () => undefined;
		error = () => undefined;
		debug = () => undefined;
	}
	return { ...jest.requireActual('@nestjs/common'), Logger: SilentLogger };
});

interface IFakeReply {
	status: number;
	data?: unknown;
}

/** The Gauzy API in a test: it answers the sign-in when the test lets it */
let mockSignIn: () => Promise<IFakeReply>;

/** Takes the place of axios' HTTP adapter: nothing leaves the process */
async function mockAdapter(config: any) {
	const { AxiosError } = jest.requireActual('axios');
	let reply: IFakeReply = { status: 404 };
	if (config.url === '/api/auth/login') {
		reply = await mockSignIn();
	} else if (config.url === '/api/user/me') {
		reply = {
			status: 200,
			data: { id: 'user-1', tenantId: 'tenant-1', employee: { organizationId: 'organization-1' } }
		};
	}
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

/** An access token the server reads an expiry from, an hour ahead */
const accessToken = () =>
	[
		Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
		Buffer.from(JSON.stringify({ sub: 'operator', exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
			'base64url'
		),
		'signature'
	].join('.');

const SIGNED_IN: IFakeReply = {
	status: 200,
	data: { token: accessToken(), refresh_token: 'refresh-1', user: { id: 'user-1' } }
};
const UNAUTHORIZED: IFakeReply = { status: 401, data: { statusCode: 401, message: 'Unauthorized' } };

/** A sign-in the API answers only when the test lets it */
function heldSignIn() {
	let give!: (reply: IFakeReply) => void;
	const reply = new Promise<IFakeReply>((resolve) => (give = resolve));
	mockSignIn = () => reply;
	return { give };
}

/** Lets everything that can run now run: a call that waits for nothing has answered by then */
async function turns(): Promise<void> {
	for (let turn = 0; turn < 20; turn++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

/** Whether the call has an answer yet, however it ends */
function answered(call: Promise<unknown>): () => boolean {
	let hasAnswered = false;
	void call.then(
		() => (hasAnswered = true),
		() => (hasAnswered = true)
	);
	return () => hasAnswered;
}

interface IStartedServer {
	sessionManager: SessionManager;
	HttpTransport: typeof HttpTransportClass;
	isLoginInProgress: () => boolean;
}

/** Starts the server as a deployment does: it signs in at once, and this does not wait for the answer */
function startServer(): IStartedServer {
	let started: IStartedServer;
	jest.isolateModules(() => {
		require('../common/api-client');
		const { authManager } = require('../common/auth-manager');
		started = {
			sessionManager: require('./session-manager').sessionManager,
			HttpTransport: require('../transports/http-transport').HttpTransport,
			isLoginInProgress: () => authManager.getAuthStatus().isLoginInProgress
		};
	});
	return started;
}

/** Waits for the sign-in in flight to end, whatever it gives */
async function signInEnded(server: IStartedServer): Promise<void> {
	while (server.isLoginInProgress()) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

/** Posts JSON to the transport from this machine, as a local client does */
function post(port: number, path: string, body: unknown): Promise<{ status: number; body: any }> {
	return new Promise((resolve, reject) => {
		const payload = JSON.stringify(body);
		const req = httpRequest(
			{
				host: '127.0.0.1',
				port,
				path,
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
			},
			(res) => {
				let text = '';
				res.on('data', (chunk) => (text += chunk));
				res.on('end', () =>
					resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : undefined })
				);
			}
		);
		req.on('error', reject);
		req.end(payload);
	});
}

describe('SessionManager: a session for the auto-login account asked for while the server signs in', () => {
	const savedAuthEnabled = process.env['MCP_AUTH_ENABLED'];
	let started: IStartedServer | undefined;

	beforeEach(() => {
		mockEnvironment.apiTimeout = 1000;
		// The transport validates no OAuth token in these tests: they reach it from this machine
		process.env['MCP_AUTH_ENABLED'] = 'false';
	});

	afterEach(() => {
		started?.sessionManager.shutdown();
		started = undefined;
		if (savedAuthEnabled === undefined) {
			delete process.env['MCP_AUTH_ENABLED'];
		} else {
			process.env['MCP_AUTH_ENABLED'] = savedAuthEnabled;
		}
	});

	it('is created once the sign-in has ended, for the signed-in user', async () => {
		const signIn = heldSignIn();
		started = startServer();

		const creation = started.sessionManager.createSession({ autoAuthenticate: true, loginSource: 'http' });
		const hasAnswered = answered(creation);
		await turns();
		const answeredDuringSignIn = hasAnswered();

		signIn.give(SIGNED_IN);

		await expect(creation).resolves.toMatchObject({
			userId: 'user-1',
			organizationId: 'organization-1',
			tenantId: 'tenant-1'
		});
		expect(answeredDuringSignIn).toBe(false);
	});

	it('is created by POST /sse/session from this machine once the sign-in has ended', async () => {
		const signIn = heldSignIn();
		started = startServer();
		const transport = new started.HttpTransport({
			server: {} as never,
			transportConfig: {
				port: 0,
				host: '127.0.0.1',
				cors: { origin: false, credentials: false },
				session: { enabled: true, cookieName: 'mcp-session' }
			}
		});
		await transport.start();
		try {
			const { port } = (transport as unknown as { httpServer: { address(): AddressInfo } }).httpServer.address();

			const creation = post(port, '/sse/session', {});
			const hasAnswered = answered(creation);
			await new Promise((resolve) => setTimeout(resolve, 50));
			const answeredDuringSignIn = hasAnswered();

			signIn.give(SIGNED_IN);

			expect(await creation).toMatchObject({
				status: 200,
				body: { user: { id: 'user-1', organizationId: 'organization-1' } }
			});
			expect(answeredDuringSignIn).toBe(false);
		} finally {
			await transport.stop();
		}
	});

	it('CONTROL: is refused, as before, when the sign-in gives no session', async () => {
		const signIn = heldSignIn();
		started = startServer();

		const creation = started.sessionManager.createSession({ autoAuthenticate: true, loginSource: 'http' });
		signIn.give(UNAUTHORIZED);

		await expect(creation).rejects.toThrow('User ID is required to create a session');
	});

	it('CONTROL: is created at once when the server is signed in', async () => {
		mockSignIn = async () => SIGNED_IN;
		started = startServer();
		await signInEnded(started);

		await expect(
			started.sessionManager.createSession({ autoAuthenticate: true, loginSource: 'http' })
		).resolves.toMatchObject({ userId: 'user-1' });
	});
});
