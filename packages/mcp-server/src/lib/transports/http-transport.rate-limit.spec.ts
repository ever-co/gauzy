import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { HttpTransport as HttpTransportClass } from './http-transport';

jest.mock('@nestjs/common', () => {
	class SilentLogger {
		log = () => undefined;
		warn = () => undefined;
		error = () => undefined;
		debug = () => undefined;
	}
	return { ...jest.requireActual('@nestjs/common'), Logger: SilentLogger };
});

describe('HttpTransport in production: the limit of the session routes', () => {
	const env = { ...process.env };
	let transport: HttpTransportClass;
	let HttpTransport: typeof HttpTransportClass;

	beforeAll(() => {
		HttpTransport = require('./http-transport').HttpTransport;
	}, 60_000);

	afterEach(async () => {
		await transport.stop();
		process.env = { ...env };
	});

	/** The statuses of requests with these `X-Forwarded-For` values, with a limit of two for each client. */
	async function statusesOf(
		trustedProxies: string[],
		forwardedFor: string[],
		path = '/sse/session'
	): Promise<number[]> {
		process.env['NODE_ENV'] = 'production';
		process.env['MCP_SESSION_RATE_LIMIT'] = '2';
		transport = new HttpTransport({
			server: { invokeTool: jest.fn() } as never,
			transportConfig: {
				port: 0,
				host: '127.0.0.1',
				cors: { origin: false, credentials: false },
				session: { enabled: true, cookieName: 'mcp-session' },
				trustedProxies
			}
		});
		await transport.start();
		const { httpServer } = transport as unknown as { httpServer: Server };
		const { port } = httpServer.address() as AddressInfo;
		const statuses: number[] = [];
		for (const value of forwardedFor) {
			const response = await fetch(`http://127.0.0.1:${port}${path}`, {
				method: 'POST',
				// With a token, the check against cross-site requests lets it through
				headers: { Authorization: 'Bearer spec-token', 'X-Forwarded-For': value }
			});
			statuses.push(response.status);
		}
		return statuses;
	}

	it('counts a client by the address its proxy adds, whatever the client writes in the header', async () => {
		const written = ['192.0.2.1', '192.0.2.2', '192.0.2.3'];
		const statuses = await statusesOf(
			[],
			written.map((address) => `${address}, 203.0.113.7`)
		);
		expect(statuses.map((status) => status === 429)).toEqual([false, false, true]);
	});

	it('counts two clients apart behind two proxies, once their number is set', async () => {
		const outer = '198.51.100.2';
		const clients = ['203.0.113.7', '203.0.113.7', '203.0.113.8', '203.0.113.7'];
		const statuses = await statusesOf(
			['2'],
			clients.map((client) => `${client}, ${outer}`)
		);
		expect(statuses.map((status) => status === 429)).toEqual([false, false, false, true]);
	});

	it('counts a client of a listed proxy by the address the proxy adds, on every /sse route', async () => {
		const requests = Array.from({ length: 101 }, (_, index) => `192.0.2.${index}, 203.0.113.7`);
		const statuses = await statusesOf(['127.0.0.1'], requests, '/sse/none');
		expect(statuses.filter((status) => status === 429)).toHaveLength(1);
	});
});
