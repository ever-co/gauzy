jest.mock('@gauzy/config', () => ({ environment: {}, getConfig: () => ({ plugins: [] }) }));
jest.mock('@gauzy/scheduler', () => ({ isSchedulerQueueRootEnabled: () => false }));
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/core-switch-readings').coreSwitchReadings(),
	...jest.requireActual('@gauzy/core/src/lib/bootstrap/body-parsers')
}));

import { FeatureEnum, PermissionsEnum } from '@gauzy/contracts';
import { GauzyCorePlugin } from '@gauzy/plugin';
import {
	CORE_SETTINGS_PAGES,
	groupByArea,
	pluginSettingsPages,
	pluginTitle,
	SettingsHubRegistry,
	visiblePages
} from './settings-hub.registry';
import {
	ISettingsHubPage,
	ISettingsHubPageView,
	ISettingsHubViewer,
	SettingsHubArea,
	SettingsHubAudience
} from './settings-hub.types';

@GauzyCorePlugin({
	settings: [
		{
			key: 'stock.reservationTtlMinutes',
			type: 'number',
			default: 30,
			description: 'How long a reservation holds.'
		},
		{ key: 'stock.webhookSecret', type: 'string', default: 'acme-default-secret', secret: true }
	]
})
class StockKeepingPlugin {}

@GauzyCorePlugin({})
class QuietPlugin {}

@GauzyCorePlugin({
	features: [{ code: 'FEATURE_ADVANCED_ACCESS', name: 'Advanced access' }],
	settings: [{ key: 'access.sessionMinutes', type: 'number', default: 60, description: 'How long a session lasts.' }]
})
class AdvancedAccessPlugin {}

function viewer(overrides: Partial<ISettingsHubViewer> & { permissions?: string[]; features?: string[] } = {}) {
	const permissions = overrides.permissions ?? [];
	const features = overrides.features ?? [];
	return {
		hasAnyPermission: (wanted: readonly string[]) => wanted.some((permission) => permissions.includes(permission)),
		isFeatureEnabled: (code: string) => features.includes(code),
		isSuperAdmin: overrides.isSuperAdmin ?? false,
		operates: overrides.operates ?? false
	};
}

function keysOf(views: ISettingsHubPageView[]): string[] {
	return views.map((view) => view.key);
}

const PAGE: ISettingsHubPage = {
	key: 'settings-monitoring',
	title: 'Monitoring',
	area: SettingsHubArea.MONITORING,
	route: '/pages/settings/monitoring',
	permissions: [PermissionsEnum.TENANT_SETTING],
	settings: [{ key: 'posthogHost' }, { key: 'sentryEnabled', description: 'Report errors of the tenant.' }]
};

describe('settings hub registry', () => {
	describe('visiblePages', () => {
		it('lists a page to a holder of any of its permissions', () => {
			const pages: ISettingsHubPage[] = [
				{ ...PAGE, permissions: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ALL_ORG_VIEW] }
			];

			expect(keysOf(visiblePages(pages, viewer({ permissions: [PermissionsEnum.ALL_ORG_VIEW] })))).toEqual([
				'settings-monitoring'
			]);
			expect(visiblePages(pages, viewer({ permissions: [PermissionsEnum.TENANT_SETTING] }))).toEqual([]);
		});

		it('lists a page that names no permission to every user', () => {
			expect(keysOf(visiblePages([{ ...PAGE, permissions: undefined }], viewer()))).toEqual([
				'settings-monitoring'
			]);
		});

		it('hides a page while its feature is off for the tenant', () => {
			const pages: ISettingsHubPage[] = [{ ...PAGE, permissions: undefined, featureCode: 'FEATURE_SMTP' }];

			expect(visiblePages(pages, viewer())).toEqual([]);
			expect(keysOf(visiblePages(pages, viewer({ features: ['FEATURE_SMTP'] })))).toEqual([
				'settings-monitoring'
			]);
		});

		it("keeps the installation's pages for its operator and the super admin's for super admins", () => {
			const pages: ISettingsHubPage[] = [
				{ ...PAGE, key: 'admin-installation', permissions: undefined, audience: SettingsHubAudience.OPERATOR },
				{
					...PAGE,
					key: 'settings-whats-new',
					permissions: undefined,
					audience: SettingsHubAudience.SUPER_ADMIN
				}
			];

			expect(visiblePages(pages, viewer())).toEqual([]);
			expect(keysOf(visiblePages(pages, viewer({ isSuperAdmin: true })))).toEqual(['settings-whats-new']);
			expect(keysOf(visiblePages(pages, viewer({ isSuperAdmin: true, operates: true })))).toEqual([
				'admin-installation',
				'settings-whats-new'
			]);
		});

		it('finds a page by its name, with every setting it holds', () => {
			const found = visiblePages([PAGE], viewer({ permissions: [PermissionsEnum.TENANT_SETTING] }), ' MONITOR ');

			expect(found).toEqual([
				{
					key: 'settings-monitoring',
					title: 'Monitoring',
					translationKey: null,
					area: SettingsHubArea.MONITORING,
					route: '/pages/settings/monitoring',
					plugin: null,
					shownWhen: null,
					settings: [
						{ key: 'posthogHost' },
						{ key: 'sentryEnabled', description: 'Report errors of the tenant.' }
					]
				}
			]);
		});

		it('finds a page by the name or the description of a setting it holds, with only those settings', () => {
			const holder = viewer({ permissions: [PermissionsEnum.TENANT_SETTING] });

			expect(visiblePages([PAGE], holder, 'posthog')[0].settings).toEqual([{ key: 'posthogHost' }]);
			expect(visiblePages([PAGE], holder, 'report errors')[0].settings).toEqual([
				{ key: 'sentryEnabled', description: 'Report errors of the tenant.' }
			]);
			expect(visiblePages([PAGE], holder, 'invoices')).toEqual([]);
		});

		it('never lists a page the user may not open, whatever the search', () => {
			expect(visiblePages([PAGE], viewer(), 'posthog')).toEqual([]);
		});
	});

	describe('core pages', () => {
		/** The pages a search finds, each with the keys of the settings that matched. */
		function found(query: string) {
			const user = viewer({
				permissions: [PermissionsEnum.CUSTOM_SMTP_VIEW],
				features: [FeatureEnum.FEATURE_SETTING, FeatureEnum.FEATURE_SMTP]
			});
			const pages = visiblePages(CORE_SETTINGS_PAGES, user, query);
			return pages.map((page) => ({ key: page.key, settings: page.settings.map((setting) => setting.key) }));
		}

		it('finds the general page by the theme it holds', () => {
			expect(found('theme')).toEqual([{ key: 'settings-general', settings: ['theme'] }]);
		});

		it('finds the custom SMTP page by the port it holds', () => {
			expect(found('port')).toEqual([{ key: 'settings-custom-smtp', settings: ['port'] }]);
		});

		it('names the settings of every core page that holds settings', () => {
			const withoutSettings = CORE_SETTINGS_PAGES.filter((page) => (page.settings ?? []).length === 0);

			expect(withoutSettings.map((page) => page.key)).toEqual(['settings-email-history']);
		});

		it('finds the features page by the variable of a deployment switch', () => {
			const holder = viewer({ permissions: [PermissionsEnum.ALL_ORG_VIEW] });

			const found = visiblePages(CORE_SETTINGS_PAGES, holder, 'GAUZY_CHAT_ENABLED');

			expect(keysOf(found)).toEqual(['settings-features']);
		});

		it.each(['GAUZY_TASK_TRASH_ENABLED', 'GAUZY_USER_API_TOKENS_ENABLED', 'API_CALL_LOG_ENABLED'])(
			'finds the features page by %s, a switch of the core it lists too',
			(variable) => {
				const holder = viewer({ permissions: [PermissionsEnum.ALL_ORG_VIEW] });

				const found = visiblePages(CORE_SETTINGS_PAGES, holder, variable);

				expect(keysOf(found)).toEqual(['settings-features']);
			}
		);

		it('finds the installation settings page by a variable it lists, for the operator only', () => {
			const operator = viewer({
				permissions: [PermissionsEnum.GLOBAL_SETTING],
				isSuperAdmin: true,
				operates: true
			});
			const superAdmin = viewer({ permissions: [PermissionsEnum.GLOBAL_SETTING], isSuperAdmin: true });

			expect(keysOf(visiblePages(CORE_SETTINGS_PAGES, operator, 'THROTTLE_LIMIT'))).toEqual([
				'admin-installation'
			]);
			expect(visiblePages(CORE_SETTINGS_PAGES, superAdmin, 'THROTTLE_LIMIT')).toEqual([]);
		});

		it('gives every page a distinct key', () => {
			const keys = CORE_SETTINGS_PAGES.map((page) => page.key);

			expect(new Set(keys).size).toBe(keys.length);
		});
	});

	describe('plugin settings', () => {
		it("lists each loaded plugin's settings as its own section, names and descriptions only", () => {
			const pages = pluginSettingsPages([StockKeepingPlugin, QuietPlugin, AdvancedAccessPlugin]);

			expect(pages).toEqual([
				{
					key: 'plugin.StockKeepingPlugin',
					title: 'Stock Keeping',
					area: SettingsHubArea.PLUGINS,
					permissions: [PermissionsEnum.TENANT_SETTING],
					audience: SettingsHubAudience.OPERATOR,
					plugin: 'StockKeepingPlugin',
					settings: [
						{ key: 'stock.reservationTtlMinutes', description: 'How long a reservation holds.' },
						{ key: 'stock.webhookSecret', description: undefined }
					]
				},
				{
					key: 'plugin.AdvancedAccessPlugin',
					title: 'Advanced Access',
					area: SettingsHubArea.PLUGINS,
					permissions: [PermissionsEnum.TENANT_SETTING],
					featureCode: 'FEATURE_ADVANCED_ACCESS',
					plugin: 'AdvancedAccessPlugin',
					settings: [{ key: 'access.sessionMinutes', description: 'How long a session lasts.' }]
				}
			]);
			expect(JSON.stringify(pages)).not.toContain('acme-default-secret');
		});

		it("shows a plugin's section to a TENANT_SETTING holder only while the plugin's feature is on", () => {
			const pages = pluginSettingsPages([AdvancedAccessPlugin]);
			const holder = { permissions: [PermissionsEnum.TENANT_SETTING] };

			expect(keysOf(visiblePages(pages, viewer({ ...holder, features: ['FEATURE_ADVANCED_ACCESS'] })))).toEqual([
				'plugin.AdvancedAccessPlugin'
			]);
			expect(visiblePages(pages, viewer(holder))).toEqual([]);
			expect(visiblePages(pages, viewer({ ...holder, isSuperAdmin: true, operates: true }))).toEqual([]);
		});

		it('shows the section of a plugin that declares no feature to the operator alone', () => {
			const pages = pluginSettingsPages([StockKeepingPlugin]);
			const holder = { permissions: [PermissionsEnum.TENANT_SETTING] };

			expect(visiblePages(pages, viewer(holder))).toEqual([]);
			expect(visiblePages(pages, viewer({ ...holder, isSuperAdmin: true }))).toEqual([]);
			expect(keysOf(visiblePages(pages, viewer({ ...holder, isSuperAdmin: true, operates: true })))).toEqual([
				'plugin.StockKeepingPlugin'
			]);
		});

		it('names a plugin by its class, in words', () => {
			expect(pluginTitle('AdminConsolePlugin')).toBe('Admin Console');
			expect(pluginTitle('IntegrationHubPlugin')).toBe('Integration Hub');
		});
	});

	describe('groupByArea', () => {
		it('groups the pages by area, in the order the areas are declared, leaving out empty areas', () => {
			const holder = viewer({ permissions: [PermissionsEnum.TENANT_SETTING, PermissionsEnum.OAUTH_CLIENT_VIEW] });
			const pages = visiblePages(CORE_SETTINGS_PAGES, holder);

			const areas = groupByArea(pages).map((group) => ({ area: group.area, pages: keysOf(group.pages) }));

			expect(areas).toEqual([
				{ area: SettingsHubArea.ACCESS, pages: ['settings-oauth-clients', 'settings-api-tokens'] },
				{ area: SettingsHubArea.MONITORING, pages: ['settings-monitoring'] },
				{ area: SettingsHubArea.BILLING, pages: ['settings-billing'] }
			]);
		});
	});

	describe('SettingsHubRegistry', () => {
		it('lists the core pages, the registered ones, then the loaded plugins sections', () => {
			const registry = new SettingsHubRegistry();
			registry.register({ ...PAGE, key: 'admin-jobs', area: SettingsHubArea.INSTALLATION });

			const keys = registry.pages([StockKeepingPlugin]).map((page) => page.key);

			expect(keys.slice(-2)).toEqual(['admin-jobs', 'plugin.StockKeepingPlugin']);
			expect(keys.slice(0, CORE_SETTINGS_PAGES.length)).toEqual(CORE_SETTINGS_PAGES.map((page) => page.key));
		});

		it('refuses a second page under a key it already lists', () => {
			const registry = new SettingsHubRegistry();

			expect(() => registry.register({ ...PAGE, key: 'settings-general' })).toThrow('settings-general');
		});
	});
});
