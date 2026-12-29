import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The optional sign-in plugins are part of the API only when switched on, and only by the exact
 * value `true`. Every other plugin import of `plugins.ts` is replaced by a stub here, so the test
 * measures the switches and nothing else.
 */
const PLUGINS_SOURCE = readFileSync(join(__dirname, 'plugins.ts'), 'utf8');
const STUBBED = Array.from(PLUGINS_SOURCE.matchAll(/from '((?:@gauzy\/plugin-|\.\/)[^']+)'/g), (match) => match[1]).filter(
	(name) =>
		name !== '@gauzy/plugin-auth-zitadel' &&
		name !== '@gauzy/plugin-auth-keycloak' &&
		name !== '@gauzy/plugin-auth-oidc' &&
		name !== '@gauzy/plugin-ever-stats' &&
		name !== '@gauzy/plugin-ever-connect' &&
		name !== '@gauzy/plugin-integration-ever-works' &&
		name !== '@gauzy/plugin-integration-linear' &&
		name !== '@gauzy/plugin-integration-jira' &&
		name !== '@gauzy/plugin-integration-asana' &&
		name !== '@gauzy/plugin-integration-trello' &&
		name !== '@gauzy/plugin-inbox' &&
		name !== '@gauzy/plugin-realtime' &&
		name !== '@gauzy/plugin-chat' &&
		name !== '@gauzy/plugin-task-automations' &&
		name !== '@gauzy/plugin-report-builder' &&
		name !== '@gauzy/plugin-integration-hub' &&
		name !== '@gauzy/plugin-advanced-access' &&
		name !== '@gauzy/plugin-accounting' &&
		name !== '@gauzy/plugin-email-provider-resend' &&
		name !== '@gauzy/plugin-email-provider-postmark' &&
		name !== '@gauzy/plugin-email-provider-mailgun' &&
		name !== '@gauzy/plugin-email-provider-sendgrid' &&
		name !== '@gauzy/plugin-email-provider-ses' &&
		name !== '@gauzy/plugin-business-documents' &&
		name !== '@gauzy/plugin-performance-reviews' &&
		name !== '@gauzy/plugin-inventory-valuation' &&
		name !== '@gauzy/plugin-time-off-policies' &&
		name !== '@gauzy/plugin-manufacturing' &&
		name !== '@gauzy/plugin-organization-structure' &&
		name !== '@gauzy/plugin-hr-lifecycle' &&
		name !== '@gauzy/plugin-attendance' &&
		name !== '@gauzy/plugin-shifts' &&
		name !== '@gauzy/plugin-payroll' &&
		name !== '@gauzy/plugin-fixed-assets' &&
		name !== '@gauzy/plugin-admin-console'
);

class AuthZitadelPlugin {}
class AuthKeycloakPlugin {}
class AuthOidcPlugin {}
class EverStatsPlugin {}
class EverConnectPlugin {}
class EverConnectLicencePlugin {}
class IntegrationEverWorksPlugin {}
class IntegrationLinearPlugin {}
class IntegrationJiraPlugin {}
class IntegrationJiraCloudPlugin {}
class IntegrationAsanaPlugin {}
class IntegrationTrelloPlugin {}
class InboxPlugin {}
class RealtimePlugin {}
class ChatPlugin {}
class TaskAutomationsPlugin {}
class ReportBuilderPlugin {}
class IntegrationHubPlugin {}
class AdvancedAccessPlugin {}
class AccountingPlugin {}
class EmailProviderSesPlugin {}
class EmailProviderSendGridPlugin {}
class EmailProviderMailgunPlugin {}
class EmailProviderPostmarkPlugin {}
class InboxEmailPlugin {}
class InboxDeliveryPlugin {}
class EmailProviderResendPlugin {}
class BusinessDocumentsPlugin {}
class PerformanceReviewsPlugin {}
class InventoryValuationPlugin {}
class TimeOffPoliciesPlugin {}
class ManufacturingPlugin {}
class OrganizationStructurePlugin {}
class HrLifecyclePlugin {}
class PayrollPlugin {}
class AdminConsolePlugin {}
class AttendancePlugin {}
class ShiftsPlugin {}
class FixedAssetsPlugin {}

/** A stand-in plugin class; `init()` mimics the configurable plugins. */
function stubPluginClass() {
	return class StubPlugin {
		static init() {
			return StubPlugin;
		}
	};
}

function loadPlugins(env: Record<string, string | undefined>, before?: () => void): unknown[] {
	const saved = { ...process.env };
	Object.assign(process.env, env);
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) {
			delete process.env[key];
		}
	}
	try {
		let plugins: unknown[] = [];
		jest.isolateModules(() => {
			before?.();
			for (const name of STUBBED) {
				jest.doMock(name, () => new Proxy({}, { get: () => stubPluginClass() }));
			}
			jest.doMock('@gauzy/plugin-auth-zitadel', () => ({
				AuthZitadelPlugin,
				isZitadelEnabled: jest.requireActual('../../../packages/plugins/auth-zitadel/src/lib/auth-zitadel.config').isZitadelEnabled
			}));
			jest.doMock('@gauzy/plugin-auth-keycloak', () => ({
				AuthKeycloakPlugin,
				isKeycloakEnabled: jest.requireActual('../../../packages/plugins/auth-keycloak/src/lib/auth-keycloak.config').isKeycloakEnabled
			}));
			jest.doMock('@gauzy/plugin-auth-oidc', () => ({
				AuthOidcPlugin,
				isOidcEnabled: jest.requireActual('../../../packages/plugins/auth-oidc/src/lib/auth-oidc.config').isOidcEnabled
			}));
			jest.doMock('@gauzy/plugin-ever-stats', () => ({
				EverStatsPlugin,
				isEverStatsEnabled: jest.requireActual('../../../packages/plugins/ever-stats/src/lib/ever-stats-enabled').isEverStatsEnabled
			}));
			jest.doMock('@gauzy/plugin-ever-connect', () => ({
				EverConnectPlugin,
				EverConnectLicencePlugin,
				isEverConnectEnabled: jest.requireActual('../../../packages/plugins/ever-connect/src/lib/ever-connect-enabled').isEverConnectEnabled
			}));
			jest.doMock('@gauzy/plugin-integration-ever-works', () => ({
				IntegrationEverWorksPlugin,
				isEverWorksEnabled: jest.requireActual('../../../packages/plugins/integration-ever-works/src/lib/ever-works-enabled').isEverWorksEnabled
			}));
			jest.doMock('@gauzy/plugin-integration-linear', () => ({
				IntegrationLinearPlugin,
				isLinearEnabled: jest.requireActual('../../../packages/plugins/integration-linear/src/lib/linear-enabled').isLinearEnabled
			}));
			jest.doMock('@gauzy/plugin-integration-jira', () => ({
				IntegrationJiraPlugin,
				IntegrationJiraCloudPlugin,
				isJiraEnabled: jest.requireActual('../../../packages/plugins/integration-jira/src/lib/jira-enabled').isJiraEnabled
			}));
			jest.doMock('@gauzy/plugin-integration-asana', () => ({
				IntegrationAsanaPlugin,
				isAsanaEnabled: jest.requireActual('../../../packages/plugins/integration-asana/src/lib/asana-enabled').isAsanaEnabled
			}));
			jest.doMock('@gauzy/plugin-integration-trello', () => ({
				IntegrationTrelloPlugin,
				isTrelloEnabled: jest.requireActual('../../../packages/plugins/integration-trello/src/lib/trello-enabled').isTrelloEnabled
			}));
			jest.doMock('@gauzy/plugin-inbox', () => ({
				InboxPlugin,
				InboxEmailPlugin,
				InboxDeliveryPlugin,
				isInboxEnabled: jest.requireActual('../../../packages/plugins/inbox/src/lib/inbox-enabled').isInboxEnabled,
				isInboxNotificationEmailEnabled: jest.requireActual('../../../packages/plugins/inbox/src/lib/inbox-enabled').isInboxNotificationEmailEnabled,
				isInboxWebPushEnabled: jest.requireActual('../../../packages/plugins/inbox/src/lib/inbox-enabled').isInboxWebPushEnabled,
				isInboxEmailEnabled: jest.requireActual('../../../packages/plugins/inbox/src/lib/email/inbox-email-enabled').isInboxEmailEnabled
			}));
			jest.doMock('@gauzy/plugin-realtime', () => ({
				RealtimePlugin,
				isRealtimeEnabled: jest.requireActual('../../../packages/plugins/realtime/src/lib/realtime-enabled').isRealtimeEnabled
			}));
			jest.doMock('@gauzy/plugin-chat', () => ({
				ChatPlugin,
				isChatEnabled: jest.requireActual('../../../packages/plugins/chat/src/lib/chat-enabled').isChatEnabled
			}));
			jest.doMock('@gauzy/plugin-task-automations', () => ({
				TaskAutomationsPlugin,
				isTaskAutomationsEnabled: jest.requireActual('../../../packages/plugins/task-automations/src/lib/task-automations-enabled')
					.isTaskAutomationsEnabled
			}));
			// The package's own list builder runs, over a stand-in of its plugin class.
			jest.doMock('../../../packages/plugins/report-builder/src/lib/report-builder.plugin', () => ({ ReportBuilderPlugin }));
			jest.doMock('@gauzy/plugin-report-builder', () =>
				jest.requireActual('../../../packages/plugins/report-builder/src/lib/report-builder-plugins')
			);
			jest.doMock('@gauzy/plugin-integration-hub', () => ({
				IntegrationHubPlugin,
				isIntegrationHubEnabled: jest.requireActual('../../../packages/plugins/integration-hub/src/lib/integration-hub-enabled')
					.isIntegrationHubEnabled
			}));
			jest.doMock('@gauzy/plugin-advanced-access', () => ({
				AdvancedAccessPlugin,
				isAdvancedAccessEnabled: jest.requireActual('../../../packages/plugins/advanced-access/src/lib/advanced-access-enabled')
					.isAdvancedAccessEnabled
			}));
			jest.doMock('@gauzy/plugin-accounting', () => ({
				AccountingPlugin,
				isAccountingEnabled: jest.requireActual('../../../packages/plugins/accounting/src/lib/accounting-enabled').isAccountingEnabled
			}));
			// The Docs package also exports the switch of its live sessions, called while the list is built.
			jest.doMock('@gauzy/plugin-docs', () => ({
				DocsPlugin: stubPluginClass(),
				DocsLivePlugin: stubPluginClass(),
				isDocsLiveEnabled: jest.requireActual('../../../packages/plugins/docs/src/lib/live/docs-live.config').isDocsLiveEnabled
			}));
			jest.doMock('@gauzy/plugin-email-provider-resend', () => ({
				EmailProviderResendPlugin,
				isResendEnabled: jest.requireActual('../../../packages/plugins/email-provider-resend/src/lib/resend-enabled').isResendEnabled
			}));
			jest.doMock('@gauzy/plugin-email-provider-postmark', () => ({
				EmailProviderPostmarkPlugin,
				isPostmarkEnabled: jest.requireActual('../../../packages/plugins/email-provider-postmark/src/lib/postmark-enabled').isPostmarkEnabled
			}));
			jest.doMock('@gauzy/plugin-email-provider-mailgun', () => ({
				EmailProviderMailgunPlugin,
				isMailgunEnabled: jest.requireActual('../../../packages/plugins/email-provider-mailgun/src/lib/mailgun-enabled').isMailgunEnabled
			}));
			jest.doMock('@gauzy/plugin-email-provider-sendgrid', () => ({
				EmailProviderSendGridPlugin,
				isSendGridEnabled: jest.requireActual('../../../packages/plugins/email-provider-sendgrid/src/lib/sendgrid-enabled').isSendGridEnabled
			}));
			jest.doMock('@gauzy/plugin-email-provider-ses', () => ({
				EmailProviderSesPlugin,
				isSesEnabled: jest.requireActual('../../../packages/plugins/email-provider-ses/src/lib/ses-enabled').isSesEnabled
			}));
			jest.doMock('@gauzy/plugin-business-documents', () => ({ BusinessDocumentsPlugin }));
			jest.doMock('@gauzy/plugin-performance-reviews', () => ({ PerformanceReviewsPlugin }));
			jest.doMock('@gauzy/plugin-inventory-valuation', () => ({ InventoryValuationPlugin }));
			jest.doMock('@gauzy/plugin-time-off-policies', () => ({ TimeOffPoliciesPlugin }));
			jest.doMock('@gauzy/plugin-manufacturing', () => ({ ManufacturingPlugin }));
			jest.doMock('@gauzy/plugin-organization-structure', () => ({ OrganizationStructurePlugin }));
			jest.doMock('@gauzy/plugin-hr-lifecycle', () => ({ HrLifecyclePlugin }));
			jest.doMock('@gauzy/plugin-payroll', () => ({ PayrollPlugin }));
			jest.doMock('@gauzy/plugin-admin-console', () => ({ AdminConsolePlugin }));
			jest.doMock('@gauzy/plugin-attendance', () => ({ AttendancePlugin }));
			jest.doMock('@gauzy/plugin-shifts', () => ({ ShiftsPlugin }));
			jest.doMock('@gauzy/plugin-fixed-assets', () => ({ FixedAssetsPlugin }));
			// eslint-disable-next-line @typescript-eslint/no-var-requires
			plugins = require('./plugins').plugins;
		});
		return plugins;
	} finally {
		process.env = saved;
	}
}

describe('API plugin list: optional sign-in plugins', () => {
	const keycloakConfigured = {
		KEYCLOAK_CLIENT_ID: 'gauzy',
		KEYCLOAK_CLIENT_SECRET: 'a-real-secret',
		KEYCLOAK_REALM: 'gauzy',
		KEYCLOAK_AUTH_SERVER_URL: 'https://id.example.test'
	};

	it.each([
		['both off (defaults)', {}, false, false],
		['Ever ID on', { ZITADEL_ENABLED: 'true' }, true, false],
		['Keycloak on', { KEYCLOAK_ENABLED: 'true', ...keycloakConfigured }, false, true],
		['both on', { ZITADEL_ENABLED: 'true', KEYCLOAK_ENABLED: 'true', ...keycloakConfigured }, true, true],
		['Keycloak configured but not switched on', { ...keycloakConfigured }, false, false],
		['Keycloak switched on with the sample placeholders', { ...keycloakConfigured, KEYCLOAK_ENABLED: 'true', KEYCLOAK_CLIENT_ID: 'XXXXXXX', KEYCLOAK_CLIENT_SECRET: 'XXXXXXX' }, false, false],
		['Keycloak switched on without a realm', { ...keycloakConfigured, KEYCLOAK_ENABLED: 'true', KEYCLOAK_REALM: '' }, false, false],
		['ZITADEL_ENABLED=TRUE', { ZITADEL_ENABLED: 'TRUE' }, false, false],
		['ZITADEL_ENABLED=1', { ZITADEL_ENABLED: '1' }, false, false],
		['ZITADEL_ENABLED=yes', { ZITADEL_ENABLED: 'yes' }, false, false],
		['KEYCLOAK_ENABLED=1', { KEYCLOAK_ENABLED: '1', ...keycloakConfigured }, false, false]
	])('%s', (_name, env, zitadel, keycloak) => {
		const plugins = loadPlugins({ ZITADEL_ENABLED: undefined, KEYCLOAK_ENABLED: undefined, ...env });
		expect(plugins.includes(AuthZitadelPlugin)).toBe(zitadel);
		expect(plugins.includes(AuthKeycloakPlugin)).toBe(keycloak);
	});
});

describe('API plugin list: OpenID Connect sign-in', () => {
	const oidcConfigured = {
		OIDC_ISSUER: 'https://id.example.test/application/o/gauzy/',
		OIDC_CLIENT_ID: 'gauzy',
		OIDC_CLIENT_SECRET: 'a-real-secret'
	};
	const off = { OIDC_ENABLED: undefined, OIDC_ISSUER: undefined, OIDC_CLIENT_ID: undefined, OIDC_CLIENT_SECRET: undefined };

	it.each([
		['unset (the default)', {}, false],
		['false', { OIDC_ENABLED: 'false', ...oidcConfigured }, false],
		['configured but not switched on', { ...oidcConfigured }, false],
		['on', { OIDC_ENABLED: 'true', ...oidcConfigured }, true],
		['on with the sample placeholders', { ...oidcConfigured, OIDC_ENABLED: 'true', OIDC_CLIENT_ID: 'XXXXXXX', OIDC_CLIENT_SECRET: 'XXXXXXX' }, false],
		['on without an issuer', { ...oidcConfigured, OIDC_ENABLED: 'true', OIDC_ISSUER: '' }, false],
		['on with a plain-http issuer on another host', { ...oidcConfigured, OIDC_ENABLED: 'true', OIDC_ISSUER: 'http://id.example.test' }, false],
		['OIDC_ENABLED=TRUE', { ...oidcConfigured, OIDC_ENABLED: 'TRUE' }, false],
		['OIDC_ENABLED=1', { ...oidcConfigured, OIDC_ENABLED: '1' }, false]
	])('%s', (_name, env, loaded) => {
		const plugins = loadPlugins({ ...off, ...env });
		expect(plugins.includes(AuthOidcPlugin)).toBe(loaded);
	});

	// Independent of the other sign-in plugins: each switch loads exactly its own.
	const combinations = [false, true].flatMap((zitadel) => [false, true].flatMap((keycloak) => [false, true].map((oidc) => ({ zitadel, keycloak, oidc }))));
	it.each(combinations)('Ever ID $zitadel, Keycloak $keycloak, OpenID Connect $oidc', ({ zitadel, keycloak, oidc }) => {
		const plugins = loadPlugins({
			ZITADEL_ENABLED: zitadel ? 'true' : undefined,
			KEYCLOAK_ENABLED: keycloak ? 'true' : undefined,
			KEYCLOAK_CLIENT_ID: 'gauzy',
			KEYCLOAK_CLIENT_SECRET: 'a-real-secret',
			KEYCLOAK_REALM: 'gauzy',
			KEYCLOAK_AUTH_SERVER_URL: 'https://id.example.test',
			...oidcConfigured,
			OIDC_ENABLED: oidc ? 'true' : undefined
		});
		expect([plugins.includes(AuthZitadelPlugin), plugins.includes(AuthKeycloakPlugin), plugins.includes(AuthOidcPlugin)]).toEqual([zitadel, keycloak, oidc]);
	});
});

describe('API plugin list: anonymous usage statistics', () => {
	it.each([
		['unset (the default)', undefined, true, 0],
		['true', 'true', true, 0],
		['false', 'false', false, 0],
		['TRUE', 'TRUE', true, 1],
		['1', '1', true, 1]
	])('EVER_STATS_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EVER_STATS_ENABLED: value });
			expect(plugins.includes(EverStatsPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('EVER_STATS_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: Ever Platform connection', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1],
		['yes', 'yes', false, 1]
	])('EVER_CONNECT_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EVER_CONNECT_ENABLED: value });
			expect(plugins.includes(EverConnectPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('EVER_CONNECT_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	// The licence summary answers "not connected" where the connection is off: it is loaded with every value.
	it.each([
		['unset (the default)', undefined],
		['false', 'false'],
		['true', 'true'],
		['yes', 'yes']
	])('EVER_CONNECT_ENABLED %s: the licence summary is loaded, once', (_name, value) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EVER_CONNECT_ENABLED: value });
			expect(plugins.filter((plugin) => plugin === EverConnectLicencePlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});

	// The optional plugins are independent: every combination of the switches loads exactly its own.
	const combinations = [false, true].flatMap((stats) =>
		[false, true].flatMap((connect) => [false, true].flatMap((zitadel) => [false, true].map((keycloak) => ({ stats, connect, zitadel, keycloak }))))
	);
	it.each(combinations)('statistics $stats, connection $connect, Ever ID $zitadel, Keycloak $keycloak', ({ stats, connect, zitadel, keycloak }) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({
				EVER_STATS_ENABLED: stats ? undefined : 'false',
				EVER_CONNECT_ENABLED: connect ? 'true' : undefined,
				ZITADEL_ENABLED: zitadel ? 'true' : undefined,
				KEYCLOAK_ENABLED: keycloak ? 'true' : undefined,
				KEYCLOAK_CLIENT_ID: 'gauzy',
				KEYCLOAK_CLIENT_SECRET: 'a-real-secret',
				KEYCLOAK_REALM: 'gauzy',
				KEYCLOAK_AUTH_SERVER_URL: 'https://id.example.test'
			});
			expect([plugins.includes(EverStatsPlugin), plugins.includes(EverConnectPlugin), plugins.includes(AuthZitadelPlugin), plugins.includes(AuthKeycloakPlugin)]).toEqual([
				stats,
				connect,
				zitadel,
				keycloak
			]);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: Ever Works integration', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1],
		['yes', 'yes', false, 1]
	])('EVER_WORKS_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EVER_WORKS_ENABLED: value });
			expect(plugins.includes(IntegrationEverWorksPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('EVER_WORKS_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	// Independent of the other optional plugins: each switch loads exactly its own.
	it.each([
		[false, false],
		[false, true],
		[true, false],
		[true, true]
	])('Ever Works %s, Ever Platform connection %s', (works, connect) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({
				EVER_WORKS_ENABLED: works ? 'true' : undefined,
				EVER_CONNECT_ENABLED: connect ? 'true' : undefined
			});
			expect([plugins.includes(IntegrationEverWorksPlugin), plugins.includes(EverConnectPlugin)]).toEqual([works, connect]);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: Linear integration', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('LINEAR_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ LINEAR_ENABLED: value });
			expect(plugins.includes(IntegrationLinearPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('LINEAR_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: Jira integration', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('JIRA_ENABLED %s: sync loaded %s, %i log line(s); the Connect descriptor routes always', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ JIRA_ENABLED: value });
			expect(plugins.includes(IntegrationJiraPlugin)).toBe(true);
			expect(plugins.includes(IntegrationJiraCloudPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('JIRA_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('lists the sync right after the Connect plugin, whose routes under the same prefix must be registered first', () => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ JIRA_ENABLED: 'true' });
			expect(plugins.indexOf(IntegrationJiraCloudPlugin)).toBe(plugins.indexOf(IntegrationJiraPlugin) + 1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: Asana integration', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['yes', 'yes', false, 1]
	])('ASANA_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ ASANA_ENABLED: value });
			expect(plugins.includes(IntegrationAsanaPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('ASANA_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: Trello integration', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['yes', 'yes', false, 1]
	])('TRELLO_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ TRELLO_ENABLED: value });
			expect(plugins.includes(IntegrationTrelloPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('TRELLO_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: task automations', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('GAUZY_TASK_AUTOMATIONS_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ GAUZY_TASK_AUTOMATIONS_ENABLED: value });
			expect(plugins.includes(TaskAutomationsPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('GAUZY_TASK_AUTOMATIONS_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: report builder', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1],
		['yes', 'yes', false, 1]
	])('GAUZY_REPORT_BUILDER_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ GAUZY_REPORT_BUILDER_ENABLED: value });
			expect(plugins.includes(ReportBuilderPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('GAUZY_REPORT_BUILDER_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('leaves the rest of the list as it is', () => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const off = loadPlugins({ GAUZY_REPORT_BUILDER_ENABLED: undefined });
			const on = loadPlugins({ GAUZY_REPORT_BUILDER_ENABLED: 'true' });
			expect(on.filter((plugin) => plugin !== ReportBuilderPlugin)).toHaveLength(off.length);
			expect(on).toHaveLength(off.length + 1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: integration hub', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('GAUZY_INTEGRATION_HUB_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ GAUZY_INTEGRATION_HUB_ENABLED: value });
			expect(plugins.includes(IntegrationHubPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('GAUZY_INTEGRATION_HUB_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('adds itself and nothing else when switched on, and leaves the list as it is when off', () => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const off = loadPlugins({ GAUZY_INTEGRATION_HUB_ENABLED: undefined });
			const on = loadPlugins({ GAUZY_INTEGRATION_HUB_ENABLED: 'true' });
			expect(off.includes(IntegrationHubPlugin)).toBe(false);
			expect(on.filter((plugin) => plugin === IntegrationHubPlugin)).toHaveLength(1);
			expect(on).toHaveLength(off.length + 1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: advanced access', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('GAUZY_ADVANCED_ACCESS_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ GAUZY_ADVANCED_ACCESS_ENABLED: value });
			expect(plugins.includes(AdvancedAccessPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('GAUZY_ADVANCED_ACCESS_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('adds itself and nothing else when switched on, and leaves the list as it is when off', () => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const off = loadPlugins({ GAUZY_ADVANCED_ACCESS_ENABLED: undefined });
			const on = loadPlugins({ GAUZY_ADVANCED_ACCESS_ENABLED: 'true' });
			expect(off.includes(AdvancedAccessPlugin)).toBe(false);
			expect(on.filter((plugin) => plugin === AdvancedAccessPlugin)).toHaveLength(1);
			expect(on).toHaveLength(off.length + 1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: accounting', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1],
		['yes', 'yes', false, 1]
	])('GAUZY_ACCOUNTING_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ GAUZY_ACCOUNTING_ENABLED: value });
			expect(plugins.includes(AccountingPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('GAUZY_ACCOUNTING_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('adds itself and nothing else when switched on, and leaves the list as it is when off', () => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const off = loadPlugins({ GAUZY_ACCOUNTING_ENABLED: undefined });
			const on = loadPlugins({ GAUZY_ACCOUNTING_ENABLED: 'true' });
			expect(off.includes(AccountingPlugin)).toBe(false);
			expect(on.filter((plugin) => plugin === AccountingPlugin)).toHaveLength(1);
			expect(on).toHaveLength(off.length + 1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: time-off policies', () => {
	it.each([
		['with every switch unset', {}],
		['with optional plugins switched on', { GAUZY_INBOX_ENABLED: 'true', GAUZY_CHAT_ENABLED: 'true' }]
	])('is loaded once %s: it has no switch of its own and waits for its feature toggle', (_name, env) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins(env);
			expect(plugins.filter((plugin) => plugin === TimeOffPoliciesPlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: performance reviews', () => {
	it.each([
		['with every switch unset', {}],
		['with optional plugins switched on', { GAUZY_INBOX_ENABLED: 'true', GAUZY_CHAT_ENABLED: 'true' }]
	])('is loaded once %s: it has no switch of its own and waits for its feature toggle', (_name, env) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins(env);
			expect(plugins.filter((plugin) => plugin === PerformanceReviewsPlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: organization structure', () => {
	it.each([
		['with every switch unset', {}],
		['with optional plugins switched on', { GAUZY_INBOX_ENABLED: 'true', GAUZY_CHAT_ENABLED: 'true' }]
	])('is loaded once %s: it has no switch of its own and waits for its feature toggle', (_name, env) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins(env);
			expect(plugins.filter((plugin) => plugin === OrganizationStructurePlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: HR lifecycle', () => {
	it.each([
		['with every switch unset', {}],
		['with optional plugins switched on', { GAUZY_INBOX_ENABLED: 'true', GAUZY_CHAT_ENABLED: 'true' }]
	])('is loaded once %s: it has no switch of its own and waits for its feature toggle', (_name, env) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins(env);
			expect(plugins.filter((plugin) => plugin === HrLifecyclePlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: payroll', () => {
	it.each([
		['with every switch unset', {}],
		['with optional plugins switched on', { GAUZY_INBOX_ENABLED: 'true', GAUZY_CHAT_ENABLED: 'true' }]
	])('is loaded once %s: it has no switch of its own and waits for its feature toggle', (_name, env) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins(env);
			expect(plugins.filter((plugin) => plugin === PayrollPlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: administration console', () => {
	it.each([
		['with every switch unset', {}],
		['with optional plugins switched on', { GAUZY_INBOX_ENABLED: 'true', GAUZY_CHAT_ENABLED: 'true', EVER_STATS_ENABLED: 'false' }]
	])('is loaded once %s, with no switch of its own', (_name, env) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins(env);
			expect(plugins.filter((plugin) => plugin === AdminConsolePlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: attendance and shifts', () => {
	it.each([
		['with every switch unset', {}],
		['with optional plugins switched on', { GAUZY_INBOX_ENABLED: 'true', GAUZY_CHAT_ENABLED: 'true' }]
	])('are loaded once each %s: they have no switch of their own and wait for their feature toggles', (_name, env) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins(env);
			expect(plugins.filter((plugin) => plugin === AttendancePlugin)).toHaveLength(1);
			expect(plugins.filter((plugin) => plugin === ShiftsPlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: fixed assets', () => {
	it.each([
		['with every switch unset', {}],
		['with optional plugins switched on', { GAUZY_INBOX_ENABLED: 'true', GAUZY_CHAT_ENABLED: 'true' }]
	])('is loaded once %s: it has no switch of its own and waits for its feature toggle', (_name, env) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins(env);
			expect(plugins.filter((plugin) => plugin === FixedAssetsPlugin)).toHaveLength(1);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: Inbox', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['empty', '', false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1],
		['yes', 'yes', false, 1]
	])('GAUZY_INBOX_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ GAUZY_INBOX_ENABLED: value });
			expect(plugins.includes(InboxPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('GAUZY_INBOX_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	// Independent of the Ever Works integration (which feeds it when both are on).
	it.each([
		[false, false],
		[false, true],
		[true, false],
		[true, true]
	])('Inbox %s, Ever Works %s', (inbox, works) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({
				GAUZY_INBOX_ENABLED: inbox ? 'true' : undefined,
				EVER_WORKS_ENABLED: works ? 'true' : undefined
			});
			expect([plugins.includes(InboxPlugin), plugins.includes(IntegrationEverWorksPlugin)]).toEqual([inbox, works]);
		} finally {
			warn.mockRestore();
		}
	});
});

describe('API plugin list: Inbox email', () => {
	// Only on top of the Inbox, and only by the exact value `true` of both switches.
	it.each([
		['both unset (the default)', undefined, undefined, false, false, 0],
		['Inbox on, email unset', 'true', undefined, true, false, 0],
		['Inbox on, email false', 'true', 'false', true, false, 0],
		['Inbox on, email true', 'true', 'true', true, true, 0],
		['Inbox off, email true', undefined, 'true', false, false, 0],
		['Inbox false, email true', 'false', 'true', false, false, 0],
		['Inbox on, email TRUE', 'true', 'TRUE', true, false, 1],
		['Inbox on, email 1', 'true', '1', true, false, 1]
	])('%s: Inbox %s, email %s, %i log line(s)', (_name, inbox, email, inboxLoaded, emailLoaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ GAUZY_INBOX_ENABLED: inbox, GAUZY_INBOX_EMAIL_ENABLED: email });
			expect([plugins.includes(InboxPlugin), plugins.includes(InboxEmailPlugin)]).toEqual([inboxLoaded, emailLoaded]);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('GAUZY_INBOX_EMAIL_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('loads the email plugin after the Inbox', () => {
		const plugins = loadPlugins({ GAUZY_INBOX_ENABLED: 'true', GAUZY_INBOX_EMAIL_ENABLED: 'true' });
		expect(plugins.indexOf(InboxEmailPlugin)).toBeGreaterThan(plugins.indexOf(InboxPlugin));
	});
});

describe('API plugin list: Resend email provider', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('EMAIL_PROVIDER_RESEND_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EMAIL_PROVIDER_RESEND_ENABLED: value });
			expect(plugins.includes(EmailProviderResendPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('EMAIL_PROVIDER_RESEND_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('comes after the Inbox email plugin', () => {
		const plugins = loadPlugins({ GAUZY_INBOX_ENABLED: 'true', GAUZY_INBOX_EMAIL_ENABLED: 'true', EMAIL_PROVIDER_RESEND_ENABLED: 'true' });
		expect(plugins.indexOf(EmailProviderResendPlugin)).toBeGreaterThan(plugins.indexOf(InboxEmailPlugin));
	});
});

describe('API plugin list: Postmark email provider', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('EMAIL_PROVIDER_POSTMARK_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EMAIL_PROVIDER_POSTMARK_ENABLED: value });
			expect(plugins.includes(EmailProviderPostmarkPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('EMAIL_PROVIDER_POSTMARK_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('comes after the Inbox email plugin', () => {
		const plugins = loadPlugins({ GAUZY_INBOX_ENABLED: 'true', GAUZY_INBOX_EMAIL_ENABLED: 'true', EMAIL_PROVIDER_POSTMARK_ENABLED: 'true' });
		expect(plugins.indexOf(EmailProviderPostmarkPlugin)).toBeGreaterThan(plugins.indexOf(InboxEmailPlugin));
	});
});

describe('API plugin list: Mailgun email provider', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('EMAIL_PROVIDER_MAILGUN_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EMAIL_PROVIDER_MAILGUN_ENABLED: value });
			expect(plugins.includes(EmailProviderMailgunPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('EMAIL_PROVIDER_MAILGUN_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('comes after the Inbox email plugin', () => {
		const plugins = loadPlugins({ GAUZY_INBOX_ENABLED: 'true', GAUZY_INBOX_EMAIL_ENABLED: 'true', EMAIL_PROVIDER_MAILGUN_ENABLED: 'true' });
		expect(plugins.indexOf(EmailProviderMailgunPlugin)).toBeGreaterThan(plugins.indexOf(InboxEmailPlugin));
	});
});

describe('API plugin list: SendGrid email provider', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('EMAIL_PROVIDER_SENDGRID_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EMAIL_PROVIDER_SENDGRID_ENABLED: value });
			expect(plugins.includes(EmailProviderSendGridPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('EMAIL_PROVIDER_SENDGRID_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('comes after the Inbox email plugin', () => {
		const plugins = loadPlugins({ GAUZY_INBOX_ENABLED: 'true', GAUZY_INBOX_EMAIL_ENABLED: 'true', EMAIL_PROVIDER_SENDGRID_ENABLED: 'true' });
		expect(plugins.indexOf(EmailProviderSendGridPlugin)).toBeGreaterThan(plugins.indexOf(InboxEmailPlugin));
	});
});

describe('API plugin list: Amazon SES email provider', () => {
	it.each([
		['unset (the default)', undefined, false, 0],
		['false', 'false', false, 0],
		['true', 'true', true, 0],
		['TRUE', 'TRUE', false, 1],
		['1', '1', false, 1]
	])('EMAIL_PROVIDER_SES_ENABLED %s: loaded %s, %i log line(s)', (_name, value, loaded, lines) => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const plugins = loadPlugins({ EMAIL_PROVIDER_SES_ENABLED: value });
			expect(plugins.includes(EmailProviderSesPlugin)).toBe(loaded);
			expect(warn.mock.calls.filter(([message]) => String(message).includes('EMAIL_PROVIDER_SES_ENABLED'))).toHaveLength(lines);
		} finally {
			warn.mockRestore();
		}
	});

	it('comes after the Inbox email plugin', () => {
		const plugins = loadPlugins({ GAUZY_INBOX_ENABLED: 'true', GAUZY_INBOX_EMAIL_ENABLED: 'true', EMAIL_PROVIDER_SES_ENABLED: 'true' });
		expect(plugins.indexOf(EmailProviderSesPlugin)).toBeGreaterThan(plugins.indexOf(InboxEmailPlugin));
	});
});

describe('API plugin list: business documents', () => {
	it.each([
		['with no switch set', {}],
		['with every optional plugin switched off', { GAUZY_INBOX_ENABLED: 'false', GAUZY_REALTIME_ENABLED: 'false', GAUZY_TASK_AUTOMATIONS_ENABLED: 'false' }]
	])('loads the plugin once %s: its routes are switched per tenant by FEATURE_BUSINESS_DOCUMENTS', (_name, env) => {
		const plugins = loadPlugins(env);
		expect(plugins.filter((plugin) => plugin === BusinessDocumentsPlugin)).toHaveLength(1);
	});
});

describe('API plugin list: stock valuation', () => {
	it.each([
		['with no switch set', {}],
		[
			'with every optional plugin switched off',
			{ GAUZY_INBOX_ENABLED: 'false', GAUZY_REALTIME_ENABLED: 'false', GAUZY_TASK_AUTOMATIONS_ENABLED: 'false' }
		]
	])('loads the plugin once %s: its layers are switched per tenant by FEATURE_INVENTORY_VALUATION', (_name, env) => {
		const plugins = loadPlugins(env);
		expect(plugins.filter((plugin) => plugin === InventoryValuationPlugin)).toHaveLength(1);
	});
});

describe('API plugin list: manufacturing', () => {
	it.each([
		['with no switch set', {}],
		[
			'with every optional plugin switched off',
			{ GAUZY_INBOX_ENABLED: 'false', GAUZY_REALTIME_ENABLED: 'false', GAUZY_TASK_AUTOMATIONS_ENABLED: 'false' }
		]
	])('loads the plugin once %s: it is switched per tenant by FEATURE_MANUFACTURING', (_name, env) => {
		const plugins = loadPlugins(env);
		expect(plugins.filter((plugin) => plugin === ManufacturingPlugin)).toHaveLength(1);
	});
});

describe('API boot order: the settings files are read before the plugin list is built', () => {
	it('preload-env is the first import of main.ts', () => {
		const main = readFileSync(join(__dirname, 'main.ts'), 'utf8');
		const firstImport = main.split(/\r?\n/).find((line) => /^import\b/.test(line));
		expect(firstImport).toBe("import './preload-env';");
		expect(main).not.toMatch(/loadEnv\(\)/);
	});

	// The migration CLI builds the same plugin list as the API: the switches decide whose migrations it knows.
	it('preload-env is the first import of migration.ts', () => {
		const cli = readFileSync(join(__dirname, 'migration.ts'), 'utf8');
		const firstImport = cli.split(/\r?\n/).find((line) => /^import\b/.test(line));
		expect(firstImport).toBe("import './preload-env';");
	});

	// A deployment with DB_MIGRATIONS_RUN=false applies its migrations with `node migration.js migration:run`,
	// so the built API (and the Docker image made from it) must hold migration.js beside main.js.
	it('the API build compiles the migration CLI as a second entry point', () => {
		const project = JSON.parse(readFileSync(join(__dirname, '..', 'project.json'), 'utf8'));
		expect(project.targets.build.options.additionalEntryPoints).toContainEqual({
			entryName: 'migration',
			entryPath: 'apps/api/src/migration.ts'
		});
	});

	/** Starts the API's env loading in a working directory holding `files`, then builds the plugin list. */
	function bootIn(files: Record<string, string>): unknown[] {
		const cwd = process.cwd();
		const dir = mkdtempSync(join(tmpdir(), 'gauzy-api-env-'));
		const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
		const time = jest.spyOn(console, 'time').mockImplementation(() => undefined);
		const timeEnd = jest.spyOn(console, 'timeEnd').mockImplementation(() => undefined);
		try {
			for (const [name, content] of Object.entries(files)) {
				writeFileSync(join(dir, name), content);
			}
			process.chdir(dir);
			return loadPlugins({ EVER_STATS_ENABLED: undefined }, () => {
				require('./preload-env');
			});
		} finally {
			process.chdir(cwd);
			log.mockRestore();
			time.mockRestore();
			timeEnd.mockRestore();
			rmSync(dir, { recursive: true, force: true });
		}
	}

	it.each([
		['.env.local says false', { '.env.local': 'EVER_STATS_ENABLED=false\n' }, false],
		['.env says false', { '.env': 'EVER_STATS_ENABLED=false\n' }, false],
		['.env says false, .env.local true (it wins)', { '.env': 'EVER_STATS_ENABLED=false\n', '.env.local': 'EVER_STATS_ENABLED=true\n' }, true],
		['control: .env.local says true', { '.env.local': 'EVER_STATS_ENABLED=true\n' }, true],
		['control: no settings file', {}, true]
	])('%s: anonymous usage statistics loaded %s', (_name, files, loaded) => {
		expect(bootIn(files).includes(EverStatsPlugin)).toBe(loaded);
	});
});
