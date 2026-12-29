import type { IncomingMessage } from 'node:http';
import { WebSocketTransport } from './websocket-transport';

const PROXY = '10.0.0.1';

describe('WebSocketTransport: the limit of connections from one address', () => {
	/** How many of these connections through the proxy are let in. */
	function accepted(forwardedFor: string[]): number {
		const transport = new WebSocketTransport({
			server: {} as never,
			transportConfig: { port: 0, host: '127.0.0.1', path: '/sse', trustedProxies: [PROXY] } as never
		});
		const verifyClient = transport['verifyClient'].bind(transport);
		const results = forwardedFor.map((value) => {
			const headers = { host: 'mcp.example.test', 'x-forwarded-for': value };
			const req = { headers, socket: { remoteAddress: PROXY }, url: '/sse' } as unknown as IncomingMessage;
			return verifyClient({ req, origin: 'https://app.example.test', secure: true });
		});
		return results.filter(Boolean).length;
	}

	it('counts a client by the address the proxy adds, whatever the client writes before it', () => {
		const sameClient = Array.from({ length: 200 }, (_, index) => `192.0.2.${index}, 203.0.113.7`);
		expect(accepted(sameClient)).toBeLessThan(200);
	});

	it('counts the clients of one proxy apart', () => {
		const clients = Array.from({ length: 200 }, (_, index) => `198.51.100.${index}`);
		expect(accepted(clients)).toBe(200);
	});
});
