import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { HttpTransport as HttpTransportClass } from './http-transport';
import type { WebSocketTransport as WebSocketTransportClass } from './websocket-transport';

/** A session keeps the Gauzy login made in it, so it is only for the account whose OAuth token used it first. */
describe('The session of an MCP client that signs in with OAuth', () => {
	const env = { ...process.env };
	let HttpTransport: typeof HttpTransportClass;
	let WebSocketTransport: typeof WebSocketTransportClass;
	let http: HttpTransportClass;
	let address: string;

	/** Every token is valid here, and names the account it is for */
	const validateToken = async (token: string) => ({
		valid: true,
		subject: token.split('.')[0],
		clientId: 'client-1',
		scopes: ['mcp.read']
	});

	beforeAll(async () => {
		process.env['MCP_AUTH_ENABLED'] = 'true';
		HttpTransport = require('./http-transport').HttpTransport;
		WebSocketTransport = require('./websocket-transport').WebSocketTransport;
		http = new HttpTransport({
			server: { listTools: async () => [] } as never,
			transportConfig: {
				port: 0,
				host: '127.0.0.1',
				cors: { origin: false, credentials: false },
				session: { enabled: true, cookieName: 'mcp-session' }
			}
		});
		http['authorizationMiddleware']!['validator'].validateToken = validateToken as never;
		await http.start();
		const { httpServer } = http as unknown as { httpServer: Server };
		address = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
	}, 60_000);

	afterAll(async () => {
		await http.stop();
		process.env = { ...env };
	});

	async function newSession(): Promise<Record<string, string>> {
		const response = await fetch(`${address}/sse/session`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ userId: 'user-1', autoAuthenticate: false })
		});
		const { sessionId, csrfToken } = await response.json();
		return { 'mcp-session-id': sessionId, 'mcp-csrf-token': csrfToken };
	}

	async function listTools(session: Record<string, string>, token: string): Promise<number> {
		const response = await fetch(`${address}/sse`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...session },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
		});
		return response.status;
	}

	/** The code a WebSocket with this session is closed with, or undefined when it is let in. */
	async function connect(session: Record<string, string>, token: string): Promise<number | undefined> {
		const transport = new WebSocketTransport({
			server: {} as never,
			transportConfig: { port: 0, host: '127.0.0.1', path: '/sse', session: { enabled: true } } as never
		});
		const sessionCheck = async () => ({ valid: true, userContext: undefined });
		Object.assign(transport, { tokenValidator: { validateToken }, sessionMiddlewareInstance: sessionCheck });
		const socket = { on: jest.fn(), close: jest.fn(), send: jest.fn(), readyState: 1, bufferedAmount: 0 };
		await transport['handleConnection'](
			socket as never,
			{
				socket: { remoteAddress: '203.0.113.7' },
				headers: { host: 'mcp.example.test', authorization: `Bearer ${token}` },
				url: `/sse?sessionId=${session['mcp-session-id']}`
			} as never
		);
		return socket.close.mock.calls[0]?.[0];
	}

	it('goes on for that account, with a renewed token too', async () => {
		const session = await newSession();
		expect(await listTools(session, 'anna.1')).toBe(200);
		expect(await listTools(session, 'anna.2')).toBe(200);
		expect(await connect(session, 'anna.3')).toBeUndefined();
	});

	it('is refused to another account, over HTTP and over a WebSocket', async () => {
		const session = await newSession();
		await listTools(session, 'anna.1');
		expect(await listTools(session, 'ben.1')).toBe(403);
		expect(await connect(session, 'ben.1')).toBe(1008);
		expect(await listTools(session, 'anna.1')).toBe(200);
	});

	it('leaves an account with a session of its own alone', async () => {
		await listTools(await newSession(), 'anna.1');
		expect(await listTools(await newSession(), 'ben.1')).toBe(200);
	});

	it('is counted in the statistics for a signed-in caller or one on this machine only', async () => {
		const statsFor = async (headers: Record<string, string>) =>
			(await fetch(`${address}/sse/sessions/stats`, { headers })).status;
		const fromElsewhere = { 'X-Forwarded-For': '203.0.113.7' };
		expect(await statsFor(fromElsewhere)).toBe(401);
		expect(await statsFor({ ...fromElsewhere, Authorization: 'Bearer anna.1' })).toBe(200);
		expect(await statsFor({})).toBe(200);
	});
});
