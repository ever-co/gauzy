jest.mock('posthog-node', () => ({
	PostHog: jest.fn().mockImplementation(() => ({
		capture: jest.fn(),
		captureException: jest.fn(),
		identify: jest.fn(),
		shutdown: jest.fn().mockResolvedValue(undefined)
	}))
}));

jest.mock('dns', () => ({ ...jest.requireActual('dns'), lookup: jest.fn() }));

jest.mock('@gauzy/core', () => ({
	RequestContext: { currentRequest: jest.fn() },
	...jest.requireActual('@gauzy/core/src/lib/core/util/ssrf-safe-agent')
}));

jest.mock('@gauzy/utils', () => jest.requireActual('@gauzy/utils/src/lib/ssrf-url'));

jest.mock('@gauzy/common', () => jest.requireActual('@gauzy/common/src/lib/interfaces/IPosthogConfig'));

import * as dns from 'dns';
import { Logger } from '@nestjs/common';
import { PostHog } from 'posthog-node';
import { RequestContext } from '@gauzy/core';
import { PosthogService } from './posthog.service';
import { PosthogModuleOptions } from './posthog.interfaces';
import { assertAllowedRedirect, fetchFromTenantHost } from './tenant-host-fetch';

const INSTALLATION: PosthogModuleOptions = {
	apiKey: 'phc_installation',
	apiHost: 'http://posthog.internal:8000',
	enableErrorTracking: true,
	flushAt: 20,
	flushInterval: 10000,
	personalApiKey: 'phx_installation'
};

const PostHogMock = PostHog as unknown as jest.Mock;
const currentRequest = RequestContext.currentRequest as unknown as jest.Mock;

/** A request of a tenant with settings of its own, on an installation with global ones. */
function requestOf(tenantSettings: Record<string, string>, globalSettings: Record<string, string> = {}) {
	return { tenantSettings, resolvedSettings: { ...globalSettings, ...tenantSettings } };
}

/** The key and options of the client the service created last. */
function lastClient() {
	const [apiKey, options] = PostHogMock.mock.calls[PostHogMock.mock.calls.length - 1];
	return { apiKey, options };
}

/**
 * The host a tenant sets in its monitoring settings is one the API connects to, and the client built for it used to be
 * the same as the installation's own: any host was accepted, and exception autocapture reported the errors of the whole
 * process to the tenant's project.
 */
describe('PosthogService, the client of a tenant with its own settings', () => {
	let service: PosthogService;
	let warn: jest.SpyInstance;

	beforeEach(() => {
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		service = new PosthogService(INSTALLATION);
		PostHogMock.mockClear();
	});

	afterEach(() => {
		delete process.env['GAUZY_POSTHOG_ALLOW_PRIVATE_NETWORK'];
		warn.mockRestore();
	});

	it.each([
		'http://169.254.169.254',
		'http://127.0.0.1:6379/x?y=',
		'https://10.0.0.5',
		'http://[::1]:9000',
		'http://2130706433',
		'file:///etc/passwd'
	])('does not create a client for %s', (posthogHost) => {
		currentRequest.mockReturnValue(requestOf({ posthogHost }));

		service.track('event', 'user-1');

		expect(service.instance()).toBeNull();
		expect(PostHogMock).not.toHaveBeenCalled();
	});

	it('uses a public host, through the guarded fetch and without the personal API key', () => {
		currentRequest.mockReturnValue(requestOf({ posthogHost: 'https://eu.posthog.example.com' }));

		expect(service.instance()).not.toBeNull();
		expect(lastClient().options).toMatchObject({
			host: 'https://eu.posthog.example.com',
			fetch: fetchFromTenantHost,
			personalApiKey: undefined
		});
	});

	it('never reports the uncaught errors of the process to a project of the tenant', () => {
		currentRequest.mockReturnValue(requestOf({ posthogKey: 'phc_tenant', posthogEnableErrorTracking: 'true' }));

		service.instance();

		expect(lastClient().apiKey).toBe('phc_tenant');
		expect(lastClient().options.enableExceptionAutocapture).toBe(false);
	});

	it('leaves the host of the global settings as it is', () => {
		const globalSettings = { posthogKey: 'phc_global', posthogHost: 'http://10.0.0.9:8000' };
		currentRequest.mockReturnValue(requestOf({}, globalSettings));

		service.instance();

		expect(lastClient().options).toMatchObject({
			host: 'http://10.0.0.9:8000',
			enableExceptionAutocapture: true,
			personalApiKey: 'phx_installation'
		});
		expect(lastClient().options.fetch).toBeUndefined();
	});

	it('does not hand a tenant the client of the global settings when it names the same private host', () => {
		const globalSettings = { posthogKey: 'phc_global', posthogHost: 'http://10.0.0.9:8000' };
		currentRequest.mockReturnValue(requestOf({}, globalSettings));
		service.instance();

		currentRequest.mockReturnValue(requestOf({ ...globalSettings }));

		expect(service.instance()).toBeNull();
	});

	it('accepts a private host when the installation allows it', () => {
		process.env['GAUZY_POSTHOG_ALLOW_PRIVATE_NETWORK'] = 'true';
		currentRequest.mockReturnValue(requestOf({ posthogHost: 'http://192.168.1.20:8000' }));

		expect(service.instance()).not.toBeNull();
		expect(lastClient().options.fetch).toBeUndefined();
	});
});

describe('fetchFromTenantHost', () => {
	const lookup = dns.lookup as unknown as jest.Mock;

	it.each(['http://analytics.example.com/batch/', 'https://analytics.example.com/batch/'])(
		'refuses %s when the name resolves to a private address',
		async (url) => {
			lookup.mockImplementation((_hostname, options, callback) => {
				const address = { address: '10.0.0.5', family: 4 };
				if (options.all) {
					callback(null, [address]);
				} else {
					callback(null, address.address, address.family);
				}
			});

			const request = fetchFromTenantHost(url, { method: 'POST', headers: {}, body: '{}' });

			await expect(request).rejects.toMatchObject({ code: 'ESSRFBLOCKED' });
		}
	);

	it('refuses a redirect to a private address', () => {
		expect(() => assertAllowedRedirect({ href: 'http://169.254.169.254/latest/' })).toThrow(/refused/);
		expect(() => assertAllowedRedirect({ href: 'https://eu.posthog.example.com/batch/' })).not.toThrow();
	});
});
