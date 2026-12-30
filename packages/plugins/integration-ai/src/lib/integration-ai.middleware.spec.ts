// `@gauzy/core` drags in the whole entity graph: the middleware only needs the integration tenant service's type.
jest.mock('@gauzy/core', () => ({
	ConnectionEntityManager: class ConnectionEntityManager {},
	IntegrationTenantService: class IntegrationTenantService {},
	UserOrganization: class UserOrganization {}
}));

import { Logger } from '@nestjs/common';
import { bearerTenantId, INTEGRATION_ABSENCE_TTL_MS, IntegrationAIMiddleware } from './integration-ai.middleware';

/**
 * The middleware loads a tenant's Gauzy AI and OpenAI keys for the job routes before authentication runs. It took
 * the tenant from the `tenant-id` header or the body, so a user of one tenant could have another tenant's keys used
 * for their requests. It now reads the tenant from the bearer token's own claim.
 */
const token = (claims: object) =>
	`Bearer ${Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')}.${Buffer.from(
		JSON.stringify(claims)
	).toString('base64url')}.signature`;

describe('bearerTenantId', () => {
	it('reads the tenantId claim of a bearer token', () => {
		expect(bearerTenantId(token({ id: 'user-1', tenantId: 'tenant-1' }))).toBe('tenant-1');
	});

	it.each([
		['no header', undefined],
		['another scheme', 'Basic dXNlcjpwYXNz'],
		['a token that is not a JWT', 'Bearer abc'],
		['a payload that is not JSON', 'Bearer a.bm90LWpzb24.c'],
		['no tenant claim', token({ id: 'user-1' })],
		['a tenant claim that is not a string', token({ tenantId: { $ne: null } })]
	])('answers no tenant for %s', (_case, header) => {
		expect(bearerTenantId(header)).toBeUndefined();
	});
});

describe('IntegrationAIMiddleware', () => {
	const build = () => {
		const countMemberships = jest.fn().mockResolvedValue(0);
		const integrationTenantService = { findIntegrationTenantSettings: jest.fn().mockResolvedValue(null) };
		const cache = { get: jest.fn().mockResolvedValue(undefined), set: jest.fn() };
		const config = { resetConfig: jest.fn(), setConfig: jest.fn() };
		const middleware = new IntegrationAIMiddleware(
			cache as any,
			integrationTenantService as any,
			config as any,
			{ getRepository: () => ({ count: countMemberships }) } as any
		);
		return { middleware, integrationTenantService, config, countMemberships };
	};

	const request = (headers: Record<string, string>, body: object = {}) =>
		({
			headers: {},
			body,
			header: (name: string) => headers[name.toLowerCase()],
			path: '/job-preset',
			url: '/job-preset'
		}) as any;

	it('keeps integration credentials and failed lookup details out of diagnostics', async () => {
		const { middleware, integrationTenantService, config } = build();
		const input = request({
			authorization: token({ tenantId: 'private-tenant', organizationId: 'private-org' }),
			'organization-id': 'private-org'
		});
		input.url = '/job-preset?query=private-filter';
		integrationTenantService.findIntegrationTenantSettings
			.mockResolvedValueOnce({
				settings: [
					{ settingsName: 'apiKey', settingsValue: 'private-key' },
					{ settingsName: 'apiSecret', settingsValue: 'private-secret' }
				]
			})
			.mockRejectedValueOnce(new Error('private-error'));
		const next = jest.fn();
		const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		try {
			await middleware.use(input, {} as any, next);
			expect(config.setConfig).toHaveBeenCalledWith({ apiKey: 'private-key', apiSecret: 'private-secret' });
			await middleware.use(input, {} as any, next);
			expect(next).toHaveBeenCalledTimes(2);
			expect(warn.mock.calls).toEqual([['Gauzy AI integration settings unavailable.']]);
			expect(JSON.stringify(log.mock.calls)).not.toContain('private-');
		} finally {
			warn.mockRestore();
			log.mockRestore();
		}
	});

	it("loads the keys of the token's tenant, whatever tenant the header or the body names", async () => {
		const { middleware, integrationTenantService } = build();
		const next = jest.fn();

		await middleware.use(
			request(
				{
					authorization: token({ id: 'user-1', tenantId: 'tenant-1', organizationId: 'organization-1' }),
					'tenant-id': 'tenant-2',
					'organization-id': 'organization-1'
				},
				{ tenantId: 'tenant-3' }
			),
			{} as any,
			next
		);

		expect(integrationTenantService.findIntegrationTenantSettings).toHaveBeenCalledWith(
			expect.objectContaining({ tenantId: 'tenant-1', organizationId: 'organization-1' })
		);
		expect(next).toHaveBeenCalled();
	});

	it('loads no keys for a request without a bearer token, even when a header names a tenant', async () => {
		const { middleware, integrationTenantService } = build();
		const next = jest.fn();

		await middleware.use(
			request({ 'tenant-id': 'tenant-2', 'organization-id': 'organization-1' }),
			{} as any,
			next
		);

		expect(integrationTenantService.findIntegrationTenantSettings).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalled();
	});

	describe('for an organization other than the one of the token', () => {
		const organizationAsked = async (claims: object, memberships = 0) => {
			const { middleware, integrationTenantService, countMemberships } = build();
			countMemberships.mockResolvedValue(memberships);
			const next = jest.fn();
			const authorization = token({ id: 'user-1', tenantId: 'tenant-1', ...claims });
			await middleware.use(request({ authorization, 'organization-id': 'organization-2' }), {} as any, next);
			expect(next).toHaveBeenCalledTimes(1);
			return { asked: integrationTenantService.findIntegrationTenantSettings.mock.calls.length, countMemberships };
		};

		it('loads no keys when the caller does not belong to it', async () => {
			const { asked } = await organizationAsked({ organizationId: 'organization-1', role: 'EMPLOYEE' });
			expect(asked).toBe(0);
		});

		it('loads them for a member', async () => {
			const claims = { organizationId: 'organization-1', role: 'EMPLOYEE' };
			const { asked, countMemberships } = await organizationAsked(claims, 1);
			expect(asked).toBe(1);
			expect(countMemberships).toHaveBeenCalledWith({
				where: expect.objectContaining({
					userId: 'user-1',
					tenantId: 'tenant-1',
					organizationId: 'organization-2'
				})
			});
		});

		it.each(['SUPER_ADMIN', 'ADMIN'])('loads them for the role %s, which reaches them all', async (role) => {
			const { asked, countMemberships } = await organizationAsked({ organizationId: 'organization-1', role });
			expect(asked).toBe(1);
			expect(countMemberships).not.toHaveBeenCalled();
		});
	});
});

describe('IntegrationAIMiddleware: an organization without a Gauzy AI integration', () => {
	const request = () =>
		({
			headers: {},
			body: {},
			header: (name: string) =>
				({ authorization: token({ tenantId: 'tenant-1', organizationId: 'organization-1' }), 'organization-id': 'organization-1' })[
					name.toLowerCase()
				],
			path: '/job-preset',
			url: '/job-preset'
		}) as any;

	it('is remembered for a minute, so its next requests do not read the database again', async () => {
		const store = new Map<string, unknown>();
		const cache = {
			get: jest.fn(async (key: string) => store.get(key)),
			set: jest.fn(async (key: string, value: unknown) => void store.set(key, value))
		};
		const integrationTenantService = { findIntegrationTenantSettings: jest.fn().mockResolvedValue(null) };
		const config = { resetConfig: jest.fn(), setConfig: jest.fn() };
		const middleware = new IntegrationAIMiddleware(
			cache as any,
			integrationTenantService as any,
			config as any,
			{} as any
		);

		await middleware.use(request(), {} as any, jest.fn());
		await middleware.use(request(), {} as any, jest.fn());

		expect(integrationTenantService.findIntegrationTenantSettings).toHaveBeenCalledTimes(1);
		expect(cache.set).toHaveBeenCalledWith(
			expect.stringContaining('tenant-1_organization-1'),
			[],
			INTEGRATION_ABSENCE_TTL_MS
		);
		expect(config.setConfig).not.toHaveBeenCalled();
	});

	it('is not concluded from a lookup that failed: nothing is remembered and the next request reads again', async () => {
		const store = new Map<string, unknown>();
		const cache = {
			get: jest.fn(async (key: string) => store.get(key)),
			set: jest.fn(async (key: string, value: unknown) => void store.set(key, value))
		};
		const integrationTenantService = {
			findIntegrationTenantSettings: jest
				.fn()
				.mockRejectedValueOnce(new Error('connection terminated'))
				.mockResolvedValueOnce({ settings: [] })
		};
		const config = { resetConfig: jest.fn(), setConfig: jest.fn() };
		const middleware = new IntegrationAIMiddleware(
			cache as any,
			integrationTenantService as any,
			config as any,
			{} as any
		);
		const next = jest.fn();
		jest.spyOn(console, 'log').mockImplementation(() => undefined);

		await middleware.use(request(), {} as any, next);
		expect(cache.set).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledTimes(1);

		await middleware.use(request(), {} as any, next);
		expect(integrationTenantService.findIntegrationTenantSettings).toHaveBeenCalledTimes(2);
		(console.log as jest.Mock).mockRestore();
	});
});
