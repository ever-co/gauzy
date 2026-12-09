/**
 * No secret value in any response of the settings hub, the deployment switches and the installation settings.
 *
 * A process is planted with secrets wherever these routes read: credentials in its environment variables and in the
 * configuration computed from them, credentials inside addresses, the installation's global settings, an unknown
 * switch value, and a plugin setting's secret default. Every response of every route, refusals included, is then
 * searched for each planted value.
 */
jest.mock('@gauzy/config', () => ({
	environment: {},
	getConfig: () => ({ plugins: [] }),
	parseOnByDefaultSwitch: jest.requireActual('@gauzy/config/src/lib/environments/auth-switches.helper')
		.parseOnByDefaultSwitch
}));
jest.mock('@gauzy/scheduler', () => ({ isSchedulerQueueRootEnabled: () => false }));
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/core-switch-readings').coreSwitchReadings(),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/api-error-codes'),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/api-exception'),
	...jest.requireActual('@gauzy/core/src/lib/bootstrap/body-parsers'),
	...jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/global-setting-writer'),
	SettingSource: jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/setting-resolution').SettingSource,
	Permissions: jest.requireActual('@gauzy/core/src/lib/shared/decorators/permissions.decorator').Permissions,
	UseValidationPipe: jest.requireActual('@gauzy/core/src/lib/shared/pipes/use-validation.pipe').UseValidationPipe,
	RequestContext: {
		currentUserId: () => '6f1c2a40-0000-4000-8000-000000000001',
		hasRole: () => true,
		hasAnyPermission: () => true
	},
	TenantPermissionGuard: class TenantPermissionGuard {},
	PermissionGuard: class PermissionGuard {},
	FeatureFlagGuard: class FeatureFlagGuard {},
	FeatureService: class FeatureService {},
	TenantSettingService: class TenantSettingService {}
}));

import { IEnvironment } from '@gauzy/config';
import { FeatureService, TenantSettingService } from '@gauzy/core';
import { GauzyCorePlugin } from '@gauzy/plugin';
import { DeploymentSwitchesController } from '../installation/deployment-switches.controller';
import { DeploymentSwitchesService } from '../installation/deployment-switches.service';
import { IInstallationProcess } from '../installation/installation-process';
import { InstallationSettingsController } from '../installation/installation-settings.controller';
import { InstallationSettingsService } from '../installation/installation-settings.service';
import { SettingsHubController } from './settings-hub.controller';
import { SettingsHubRegistry } from './settings-hub.registry';
import { SettingsHubService } from './settings-hub.service';

const PLANTED = {
	posthogKey: 'planted-posthog-env-key-91f2',
	posthogGlobalKey: 'planted-posthog-global-key-0c4d',
	sentryDsn: 'https://planted-dsn-public-key@errors.acme.example.com/7',
	jitsuWriteKey: 'planted-jitsu-write-key-55aa',
	jitsuGlobalWriteKey: 'planted-jitsu-global-key-6b1e',
	urlPassword: 'planted-url-password-3e8f',
	urlToken: 'planted-url-token-a19c',
	urlUser: 'planted-url-user-77d0',
	hostPassword: 'planted-host-pass-c2b5',
	jitsuHost: 'planted-jitsu-host-not-an-address',
	connectionString: 'postgres://planted-db-user:planted-db-pass@db.acme.example.com/gauzy',
	fileProvider: 'planted-provider-value-4f0a',
	port: 'planted-port-value-1d2c',
	switchValue: 'planted-switch-value-e8e1',
	jwtSecret: 'planted-jwt-secret-90ab',
	mailPassword: 'planted-mail-password-5c3d',
	pluginDefault: 'planted-plugin-default-secret-2a7f',
	newKey: 'planted-new-posthog-key-31aa',
	newHostPassword: 'planted-new-host-pass-8d6e'
};

@GauzyCorePlugin({
	settings: [{ key: 'stock.webhookSecret', type: 'string', default: PLANTED.pluginDefault, secret: true }]
})
class StockKeepingPlugin {}

class ChatPlugin {}

/** PostHog as the API loads it, so the installation page reads and writes its global settings. */
class PosthogPlugin {}

const ADDRESS_WITH_CREDENTIALS = `https://${PLANTED.urlUser}:${PLANTED.urlPassword}@api.acme.example.com/?token=${PLANTED.urlToken}`;

const ENV: Record<string, string> = {
	API_BASE_URL: ADDRESS_WITH_CREDENTIALS,
	CLIENT_BASE_URL: PLANTED.connectionString,
	API_PORT: PLANTED.port,
	FILE_PROVIDER: PLANTED.fileProvider,
	POSTHOG_KEY: PLANTED.posthogKey,
	SENTRY_DSN: PLANTED.sentryDsn,
	JITSU_SERVER_URL: `https://${PLANTED.urlUser}:${PLANTED.urlPassword}@events.acme.example.com`,
	JITSU_SERVER_WRITE_KEY: PLANTED.jitsuWriteKey,
	GAUZY_CHAT_ENABLED: PLANTED.switchValue,
	EVER_STATS_ENABLED: PLANTED.switchValue,
	GAUZY_TASK_VIEWS_ENABLED: PLANTED.switchValue,
	API_CALL_LOG_ENABLED: PLANTED.switchValue,
	JWT_SECRET: PLANTED.jwtSecret,
	MAIL_PASSWORD: PLANTED.mailPassword
};

const ENVIRONMENT = {
	baseUrl: ENV.API_BASE_URL,
	clientBaseUrl: ENV.CLIENT_BASE_URL,
	port: ENV.API_PORT,
	demo: false,
	THROTTLE_ENABLED: true,
	THROTTLE_TTL: 60_000,
	THROTTLE_LIMIT: 600,
	AUTH_MAX_FAILED_ATTEMPTS: 10,
	AUTH_LOCKOUT_SECONDS: 900,
	authSwitches: { userRegistration: true, tenantsRegistration: true, adminPasswordReset: true },
	fileSystem: { name: ENV.FILE_PROVIDER },
	posthog: { posthogKey: PLANTED.posthogKey, posthogEnabled: true, posthogFlushInterval: 10000 },
	sentry: { dsn: PLANTED.sentryDsn },
	jitsu: { serverHost: ENV.JITSU_SERVER_URL, serverWriteKey: PLANTED.jitsuWriteKey },
	JWT_SECRET: PLANTED.jwtSecret
} as unknown as IEnvironment;

const GLOBAL_SETTINGS: Record<string, string> = {
	posthogKey: PLANTED.posthogGlobalKey,
	posthogHost: `https://marie:${PLANTED.hostPassword}@events.acme.example.com/ingest?key=${PLANTED.urlToken}`,
	jitsuHost: PLANTED.jitsuHost,
	jitsuWriteKey: PLANTED.jitsuGlobalWriteKey
};

function routes() {
	const installation: IInstallationProcess = {
		env: ENV,
		environment: ENVIRONMENT,
		plugins: () => [StockKeepingPlugin, ChatPlugin, PosthogPlugin]
	};
	const tenantSettings = {
		getGlobalSettings: jest.fn(async () => ({ ...GLOBAL_SETTINGS })),
		assertMayWriteGlobalSettings: jest.fn(async () => undefined),
		saveGlobalSettings: jest.fn(async (rows: Record<string, string>) => rows),
		countTenants: jest.fn(async () => 1)
	};
	const features = {
		isFeatureEnabled: jest.fn(async () => true),
		find: jest.fn(async () => [{ code: 'FEATURE_CHAT' }])
	};
	const settings = tenantSettings as unknown as TenantSettingService;
	const catalogue = features as unknown as FeatureService;
	return {
		hub: new SettingsHubController(
			new SettingsHubService(new SettingsHubRegistry(), catalogue, settings, installation)
		),
		switches: new DeploymentSwitchesController(new DeploymentSwitchesService(catalogue, installation)),
		installation: new InstallationSettingsController(new InstallationSettingsService(settings, installation))
	};
}

/** Every response of every route: what each answers, and what each refusal says. */
async function everyResponse(): Promise<unknown[]> {
	const { hub, switches, installation } = routes();
	const refusals = await Promise.all([
		installation.update({ values: { posthogKey: PLANTED.newKey } }).catch((error) => error),
		installation
			.update({ values: { posthogHost: `https://marie:${PLANTED.newHostPassword}@events.acme.example.com` } })
			.catch((error) => error),
		installation.update({ values: { jitsuWriteKey: PLANTED.newKey } }).catch((error) => error)
	]);
	return [
		await hub.find({}),
		await hub.find({ q: 'posthog' }),
		await hub.find({ q: 'stock' }),
		await switches.list(),
		await installation.list(),
		await installation.update({ values: { posthogEnabled: true, jitsuHost: 'https://events.acme.example.com' } }),
		...refusals.map((refusal) => ({
			response: refusal.getResponse(),
			code: refusal.code,
			message: refusal.message
		}))
	];
}

describe('console settings routes and secrets', () => {
	it.each(Object.entries(PLANTED))('answers no response holding the planted %s', async (_name, secret) => {
		const responses = await everyResponse();

		for (const response of responses) {
			expect(JSON.stringify(response)).not.toContain(secret);
		}
	});

	it('still says which secrets are set', async () => {
		const { installation } = routes();

		const views = await installation.list();

		const secrets = views.filter((view) => view.kind === 'SECRET');
		expect(secrets.map((view) => ({ key: view.key, isSet: view.isSet, value: view.value }))).toEqual([
			{ key: 'posthogKey', isSet: true, value: null },
			{ key: 'SENTRY_DSN', isSet: true, value: null },
			{ key: 'jitsuWriteKey', isSet: true, value: null }
		]);
	});
});
