import { Logger } from '@nestjs/common';
import { WebSocketTransport } from './websocket-transport';

/** The address of a socket may name its session, which is all another caller needs to take part in it. */
describe('WebSocketTransport: the session an address names', () => {
	const read = (url: string) => {
		const transport = Object.create(WebSocketTransport.prototype) as any;
		return transport.extractSessionIdFromRequest({ headers: { host: 'mcp.example.test' }, url });
	};

	afterEach(() => jest.restoreAllMocks());

	it('is read from the address', () => {
		expect(read('/sse?sessionId=abc')).toBe('abc');
		expect(read('/sse')).toBeNull();
	});

	it('is not logged when the address cannot be read', () => {
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		expect(read('http://[/sse?sessionId=secret-session')).toBeNull();
		expect(warn).toHaveBeenCalledTimes(1);
		const logged = warn.mock.calls.flat().map((part: any) => `${part} ${part?.input ?? ''}`);
		expect(logged.join(' ')).not.toContain('secret-session');
	});
});
