jest.mock('@gauzy/config', () => ({
	environment: {},
	getConfig: () => ({ plugins: [] }),
	parseOnByDefaultSwitch: jest.requireActual('@gauzy/config/src/lib/environments/auth-switches.helper')
		.parseOnByDefaultSwitch,
	parseNonNegativeInt: jest.requireActual('@gauzy/config/src/lib/environments/environment.helper').parseNonNegativeInt
}));
jest.mock('@gauzy/scheduler', () => ({ isSchedulerQueueRootEnabled: () => false }));
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/core/errors/api-error-codes'),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/api-exception'),
	...jest.requireActual('@gauzy/core/src/lib/bootstrap/body-parsers'),
	SettingSource: jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/setting-resolution').SettingSource,
	TenantSettingService: class TenantSettingService {}
}));

import { ForbiddenException, HttpStatus, Type } from '@nestjs/common';
import { IEnvironment } from '@gauzy/config';
import { DEFAULT_POSTHOG_HOST } from '@gauzy/common';
import { ApiErrorCode, TenantSettingService } from '@gauzy/core';
import { IInstallationProcess } from './installation-process';
import { InstallationSettingsService } from './installation-settings.service';
import { IInstallationSettingView } from './installation.types';

const ENVIRONMENT = {
	baseUrl: 'https://api.acme.example.com',
	clientBaseUrl: 'http://localhost:4200',
	port: 3000,
	demo: false,
	THROTTLE_ENABLED: true,
	THROTTLE_TTL: 60_000,
	THROTTLE_LIMIT: 600,
	AUTH_MAX_FAILED_ATTEMPTS: 10,
	AUTH_LOCKOUT_SECONDS: 900,
	authSwitches: { userRegistration: true, tenantsRegistration: false, adminPasswordReset: true },
	fileSystem: { name: 'LOCAL' },
	posthog: {
		posthogKey: 'phc-acme-env-key',
		posthogHost: undefined,
		posthogEnabled: true,
		posthogFlushInterval: 10000
	},
	sentry: { dsn: undefined },
	jitsu: { serverHost: undefined, serverWriteKey: undefined }
} as unknown as IEnvironment;

/** The PostHog plugin, as the API loads it while `POSTHOG_ENABLED` is true and `POSTHOG_KEY` is set. */
class PosthogPlugin {}

function serviceOver(
	env: Record<string, string | undefined>,
	globals: Record<string, string | null> = {},
	environment: IEnvironment = ENVIRONMENT,
	plugins: Array<Type<unknown>> = [PosthogPlugin]
) {
	const stored: Record<string, string | null> = { ...globals };
	const tenantSettings = {
		getGlobalSettings: jest.fn(async () => ({ ...stored })),
		assertMayWriteGlobalSettings: jest.fn(async () => undefined),
		saveGlobalSettings: jest.fn(async (rows: Record<string, string>) => Object.assign(stored, rows))
	};
	const installation: IInstallationProcess = { env, environment, plugins: () => plugins };
	const service = new InstallationSettingsService(tenantSettings as unknown as TenantSettingService, installation);
	return { service, tenantSettings };
}

function settingOf(views: IInstallationSettingView[], key: string): IInstallationSettingView {
	return views.find((view) => view.key === key);
}

describe('InstallationSettingsService', () => {
	describe('list', () => {
		it('answers a value from the environment, with the environment as its source', async () => {
			const { service } = serviceOver({ API_BASE_URL: 'https://api.acme.example.com' });

			const views = await service.list();

			expect(settingOf(views, 'API_BASE_URL')).toEqual({
				key: 'API_BASE_URL',
				area: 'PUBLIC_ADDRESS',
				kind: 'URL',
				environmentVariable: 'API_BASE_URL',
				globalSetting: null,
				source: 'ENVIRONMENT',
				masked: false,
				isSet: true,
				value: 'https://api.acme.example.com',
				environmentIgnored: false,
				writable: false
			});
		});

		it('answers the default the platform falls back to while the variable is unset', async () => {
			const { service } = serviceOver({});

			const views = await service.list();

			expect(settingOf(views, 'CLIENT_BASE_URL')).toMatchObject({
				source: 'DEFAULT',
				value: 'http://localhost:4200'
			});
			expect(settingOf(views, 'ALLOW_TENANTS_REGISTRATION')).toMatchObject({ source: 'DEFAULT', value: false });
			expect(settingOf(views, 'GRAPHQL_MAX_BODY_BYTES')).toMatchObject({ source: 'DEFAULT', value: 1024 * 1024 });
			expect(settingOf(views, 'FILE_PROVIDER')).toMatchObject({ source: 'DEFAULT', value: 'LOCAL' });
		});

		it("answers the installation's global setting above the environment, where the platform reads one", async () => {
			const { service, tenantSettings } = serviceOver(
				{ POSTHOG_ENABLED: 'true', POSTHOG_FLUSH_INTERVAL: '10000' },
				{ posthogEnabled: 'false', posthogFlushInterval: '5000', jitsuHost: null }
			);

			const views = await service.list();

			expect(settingOf(views, 'posthogEnabled')).toMatchObject({
				environmentVariable: 'POSTHOG_ENABLED',
				globalSetting: 'posthogEnabled',
				source: 'GLOBAL',
				value: false,
				writable: true
			});
			expect(settingOf(views, 'posthogFlushInterval')).toMatchObject({ source: 'GLOBAL', value: 5000 });
			expect(settingOf(views, 'jitsuHost')).toMatchObject({ source: 'DEFAULT', value: null });
			expect(tenantSettings.getGlobalSettings).toHaveBeenCalledWith([
				'posthogEnabled',
				'posthogHost',
				'posthogFlushInterval',
				'posthogKey',
				'sentryEnabled',
				'jitsuEnabled',
				'jitsuHost',
				'jitsuWriteKey'
			]);
		});

		it('says only whether a secret is set, from the environment or the global setting', async () => {
			const { service } = serviceOver(
				{ POSTHOG_KEY: 'phc-acme-env-key' },
				{ jitsuWriteKey: 'acme-global-write-key' }
			);

			const views = await service.list();

			expect(settingOf(views, 'posthogKey')).toMatchObject({
				source: 'ENVIRONMENT',
				masked: true,
				isSet: true,
				value: null,
				writable: false
			});
			expect(settingOf(views, 'jitsuWriteKey')).toMatchObject({ source: 'GLOBAL', masked: true, isSet: true });
			expect(settingOf(views, 'SENTRY_DSN')).toMatchObject({ source: 'DEFAULT', masked: true, isSet: false });
		});

		it("answers the default, saying the variable was ignored, where the reader refuses the environment's value", async () => {
			const { service } = serviceOver({ GRAPHQL_MAX_BODY_BYTES: 'invalid', APP_USER_REGISTRATION: 'maybe' });

			const views = await service.list();

			expect(settingOf(views, 'GRAPHQL_MAX_BODY_BYTES')).toMatchObject({
				source: 'DEFAULT',
				environmentIgnored: true,
				value: 1024 * 1024
			});
			expect(settingOf(views, 'APP_USER_REGISTRATION')).toMatchObject({
				source: 'DEFAULT',
				environmentIgnored: true
			});
		});

		it('answers the default, saying the variable was ignored, for a rate or sign-in limit its reader refuses', async () => {
			const { service } = serviceOver({
				THROTTLE_TTL: 'one minute',
				THROTTLE_LIMIT: '0',
				AUTH_MAX_FAILED_ATTEMPTS: '5x',
				AUTH_LOCKOUT_SECONDS: '15m'
			});

			const views = await service.list();

			for (const key of ['THROTTLE_TTL', 'THROTTLE_LIMIT', 'AUTH_MAX_FAILED_ATTEMPTS', 'AUTH_LOCKOUT_SECONDS']) {
				expect(settingOf(views, key)).toMatchObject({ source: 'DEFAULT', environmentIgnored: true });
			}
		});

		it('answers the default, saying the variable was ignored, for a PostHog flush interval its reader refuses', async () => {
			// The environment reader is `Number.parseInt(value) || 10000`.
			for (const ignored of ['0', 'ten seconds']) {
				const { service } = serviceOver({ POSTHOG_FLUSH_INTERVAL: ignored });

				expect(settingOf(await service.list(), 'posthogFlushInterval')).toMatchObject({
					source: 'DEFAULT',
					environmentIgnored: true
				});
			}
			const { service } = serviceOver({ POSTHOG_FLUSH_INTERVAL: '5000' });

			expect(settingOf(await service.list(), 'posthogFlushInterval')).toMatchObject({
				source: 'ENVIRONMENT',
				environmentIgnored: false
			});
		});

		it('answers the environment for a rate or sign-in limit its reader takes, zero attempts included', async () => {
			const { service } = serviceOver({ THROTTLE_TTL: '30000', AUTH_MAX_FAILED_ATTEMPTS: '0' });

			const views = await service.list();

			expect(settingOf(views, 'THROTTLE_TTL')).toMatchObject({
				source: 'ENVIRONMENT',
				environmentIgnored: false
			});
			expect(settingOf(views, 'AUTH_MAX_FAILED_ATTEMPTS')).toMatchObject({
				source: 'ENVIRONMENT',
				environmentIgnored: false
			});
		});

		it('answers the flush interval PostHog reads from the stored text, not another reading of it', async () => {
			const { service } = serviceOver({}, { posthogFlushInterval: '1e4' });
			const { service: zero } = serviceOver({}, { posthogFlushInterval: '0' });

			expect(settingOf(await service.list(), 'posthogFlushInterval')).toMatchObject({
				source: 'GLOBAL',
				value: 1
			});
			expect(settingOf(await zero.list(), 'posthogFlushInterval')).toMatchObject({
				source: 'GLOBAL',
				value: 10000
			});
		});

		it('answers the PostHog values from the environment or their defaults, and none as writable, where the API did not load PostHog', async () => {
			const environment = {
				...ENVIRONMENT,
				posthog: { posthogKey: undefined, posthogEnabled: true, posthogFlushInterval: 10000 }
			} as unknown as IEnvironment;
			const { service } = serviceOver(
				{ POSTHOG_ENABLED: 'true' },
				{ posthogEnabled: 'true', posthogFlushInterval: '5000' },
				environment,
				[]
			);

			const views = await service.list();

			expect(settingOf(views, 'posthogEnabled')).toMatchObject({
				source: 'ENVIRONMENT',
				value: false,
				writable: false
			});
			expect(settingOf(views, 'posthogFlushInterval')).toMatchObject({
				source: 'DEFAULT',
				value: 10000,
				writable: false
			});
			expect(settingOf(views, 'jitsuHost')).toMatchObject({ writable: true });
		});

		it('answers the environment where the reader takes its value', async () => {
			const { service } = serviceOver({ GRAPHQL_MAX_BODY_BYTES: '2097152', APP_USER_REGISTRATION: 'false' });

			const views = await service.list();

			expect(settingOf(views, 'GRAPHQL_MAX_BODY_BYTES')).toMatchObject({
				source: 'ENVIRONMENT',
				environmentIgnored: false,
				value: 2097152
			});
			expect(settingOf(views, 'APP_USER_REGISTRATION')).toMatchObject({
				source: 'ENVIRONMENT',
				environmentIgnored: false
			});
		});

		it('answers the host analytics events go to while neither the variable nor the global setting names one', async () => {
			const { service } = serviceOver({});

			const views = await service.list();

			expect(DEFAULT_POSTHOG_HOST).toMatch(/^https:\/\//);
			expect(settingOf(views, 'posthogHost')).toMatchObject({
				source: 'DEFAULT',
				masked: false,
				value: DEFAULT_POSTHOG_HOST
			});
		});

		it('answers the address of the environment above that default', async () => {
			const environment = {
				...ENVIRONMENT,
				posthog: { posthogHost: 'https://events.acme.example.com' }
			} as IEnvironment;
			const { service } = serviceOver({ POSTHOG_HOST: 'https://events.acme.example.com' }, {}, environment);

			const views = await service.list();

			expect(settingOf(views, 'posthogHost')).toMatchObject({
				source: 'ENVIRONMENT',
				value: 'https://events.acme.example.com'
			});
		});

		it('answers an address without the credentials it was configured with', async () => {
			const { service } = serviceOver(
				{},
				{ posthogHost: 'https://marie:acme-pass-1234@events.acme.example.com/' }
			);

			const views = await service.list();

			expect(settingOf(views, 'posthogHost')).toMatchObject({
				masked: false,
				value: 'https://events.acme.example.com/'
			});
		});
	});

	describe('update', () => {
		it('writes the values the platform reads from its global settings, by the operator rule', async () => {
			const { service, tenantSettings } = serviceOver({});

			await service.update({
				posthogEnabled: true,
				posthogFlushInterval: '5000',
				jitsuHost: 'https://events.acme.example.com'
			});

			expect(tenantSettings.assertMayWriteGlobalSettings).toHaveBeenCalledTimes(1);
			expect(tenantSettings.saveGlobalSettings).toHaveBeenCalledWith({
				posthogEnabled: 'true',
				posthogFlushInterval: '5000',
				jitsuHost: 'https://events.acme.example.com'
			});
			expect(tenantSettings.assertMayWriteGlobalSettings.mock.invocationCallOrder[0]).toBeLessThan(
				tenantSettings.saveGlobalSettings.mock.invocationCallOrder[0]
			);
		});

		it('answers every value as read after the change', async () => {
			const { service, tenantSettings } = serviceOver({});

			const views = await service.update({ sentryEnabled: false });

			expect(tenantSettings.getGlobalSettings).toHaveBeenCalledTimes(1);
			expect(settingOf(views, 'sentryEnabled')).toMatchObject({ source: 'GLOBAL', value: false });
		});

		it.each([
			['a key the page does not list', { SOMETHING_ELSE: 'true' }],
			['a value read from the environment only', { DEMO: true }],
			['a secret', { posthogKey: 'phc-new' }]
		])('refuses %s, and writes nothing', async (_case, values) => {
			const { service, tenantSettings } = serviceOver({});

			await expect(service.update(values)).rejects.toMatchObject({
				status: HttpStatus.BAD_REQUEST,
				code: ApiErrorCode.VALIDATION_UNKNOWN_FIELD
			});
			expect(tenantSettings.saveGlobalSettings).not.toHaveBeenCalled();
		});

		it.each([
			['a switch that is not true or false', { posthogEnabled: 'yes' }],
			['a number that is not a positive whole number', { posthogFlushInterval: '-5' }],
			['a number that is neither a number nor a text', { posthogFlushInterval: { toString: null } }],
			['a number too large to be written in plain digits', { posthogFlushInterval: 1e100 }],
			['a number past the safe integers', { posthogFlushInterval: '9007199254740993' }],
			['an address with credentials', { jitsuHost: 'https://marie:pass@events.acme.example.com' }],
			['an address with a query', { posthogHost: 'https://events.acme.example.com/?key=abc' }],
			['a value that is not a web address', { jitsuHost: 'ftp://events.acme.example.com' }]
		])('refuses %s, and writes nothing', async (_case, values) => {
			const { service, tenantSettings } = serviceOver({});

			await expect(service.update({ sentryEnabled: true, ...values })).rejects.toMatchObject({
				status: HttpStatus.BAD_REQUEST,
				code: ApiErrorCode.VALIDATION_FAILED
			});
			expect(tenantSettings.saveGlobalSettings).not.toHaveBeenCalled();
		});

		it('refuses a PostHog value where the API did not load PostHog, and writes nothing', async () => {
			const { service, tenantSettings } = serviceOver({}, {}, ENVIRONMENT, []);

			await expect(
				service.update({ jitsuHost: 'https://events.acme.example.com', posthogEnabled: true })
			).rejects.toMatchObject({
				status: HttpStatus.BAD_REQUEST,
				code: ApiErrorCode.VALIDATION_FAILED
			});
			expect(tenantSettings.saveGlobalSettings).not.toHaveBeenCalled();
		});

		it('writes nothing when the operator rule refuses the caller', async () => {
			const { service, tenantSettings } = serviceOver({});
			tenantSettings.assertMayWriteGlobalSettings.mockRejectedValueOnce(new ForbiddenException());

			await expect(service.update({ posthogEnabled: false })).rejects.toBeInstanceOf(ForbiddenException);
			expect(tenantSettings.saveGlobalSettings).not.toHaveBeenCalled();
		});

		it('writes nothing for an empty change', async () => {
			const { service, tenantSettings } = serviceOver({});

			await service.update({});

			expect(tenantSettings.assertMayWriteGlobalSettings).not.toHaveBeenCalled();
			expect(tenantSettings.saveGlobalSettings).not.toHaveBeenCalled();
		});
	});
});
