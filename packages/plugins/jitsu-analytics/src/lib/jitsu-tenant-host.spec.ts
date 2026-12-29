jest.mock('@gauzy/config', () => ({
	environment: { jitsu: { serverHost: '', serverWriteKey: '' } }
}));

jest.mock('dns', () => ({ ...jest.requireActual('dns'), lookup: jest.fn() }));

jest.mock('@gauzy/core', () => ({
	RequestContext: { currentRequest: jest.fn() },
	...jest.requireActual('@gauzy/core/src/lib/core/util/ssrf-safe-agent')
}));

jest.mock('@gauzy/utils', () => jest.requireActual('@gauzy/utils/src/lib/ssrf-url'));

import * as dns from 'dns';
import { Agent, createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { RequestContext } from '@gauzy/core';
import { JitsuAnalyticsService } from './jitsu-analytics.service';
import { fetchWithTimeout } from './jitsu-helper';
import { tenantHostAgent } from './tenant-host-agent';

const currentRequest = RequestContext.currentRequest as unknown as jest.Mock;

/**
 * The host a tenant sets in its own settings is one the API connects to: it is held to public addresses. The host the
 * operator sets, in the environment or in the global settings, is not.
 */
describe('JitsuAnalyticsService, the Jitsu host of a tenant', () => {
	let server: Server;
	let port: number;
	const received: string[] = [];

	beforeAll(async () => {
		server = createServer((request, response) => {
			received.push(String(request.url));
			if (request.url === '/moved') {
				response.writeHead(302, { location: '/landed' });
				response.end();
				return;
			}
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end('{}');
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = (server.address() as AddressInfo).port;
	});

	afterAll(async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	});

	beforeEach(() => {
		received.length = 0;
		// Every name leads to this machine, as a record its owner controls can.
		(dns.lookup as unknown as jest.Mock).mockImplementation((_host, options, callback) => {
			const address = { address: '127.0.0.1', family: 4 };
			return options.all ? callback(null, [address]) : callback(null, address.address, address.family);
		});
		for (const level of ['log', 'warn', 'error'] as const) {
			jest.spyOn(console, level).mockImplementation(() => undefined);
		}
	});

	afterEach(() => {
		delete process.env['GAUZY_JITSU_ALLOW_PRIVATE_NETWORK'];
		jest.restoreAllMocks();
	});

	const track = async (tenantSettings: Record<string, string>, globalSettings: Record<string, string> = {}) => {
		currentRequest.mockReturnValue({ tenantSettings, resolvedSettings: { ...globalSettings, ...tenantSettings } });
		const service = new JitsuAnalyticsService({ host: 'http://jitsu.internal', writeKey: 'key:secret' } as any);
		await service.trackEvent('event').catch(() => undefined);
	};

	it.each(['127.0.0.1', '[::ffff:127.0.0.1]'])(
		'is not connected to when it is a private address (%s)',
		async (host) => {
			await track({ jitsuHost: `http://${host}:${port}` });

			expect(received).toEqual([]);
		}
	);

	it('is not connected to when its name leads to a private address', async () => {
		const request = fetchWithTimeout(`http://analytics.example.com:${port}/`, { agent: tenantHostAgent });

		await expect(request).rejects.toThrow('127.0.0.1');
		expect(dns.lookup).toHaveBeenCalledWith('analytics.example.com', expect.anything(), expect.anything());
		expect(received).toEqual([]);
	});

	it('may be on a private network when the installation allows it', async () => {
		process.env['GAUZY_JITSU_ALLOW_PRIVATE_NETWORK'] = 'true';

		await track({ jitsuHost: `http://127.0.0.1:${port}` });

		expect(received).toHaveLength(1);
	});

	it('is not held to it when the operator set it in the global settings', async () => {
		await track({}, { jitsuHost: `http://127.0.0.1:${port}` });

		expect(received).toHaveLength(1);
	});

	it('is checked on every hop, a redirect included', async () => {
		const asked: string[] = [];
		const agent = (url: URL) => {
			asked.push(url.pathname);
			return new Agent();
		};

		await fetchWithTimeout(`http://127.0.0.1:${port}/moved`, { agent });

		expect(asked).toEqual(['/moved', '/landed']);
	});
});
