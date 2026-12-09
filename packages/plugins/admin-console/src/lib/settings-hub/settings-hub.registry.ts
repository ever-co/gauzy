import { DynamicModule, Injectable, Type } from '@nestjs/common';
import { FeatureEnum, PermissionsEnum } from '@gauzy/contracts';
import { getFeaturesFromPlugins, getSettingsFromPlugins } from '@gauzy/plugin';
import { pluginClassName } from '../common/plugin-class-name';
import { CORE_DEPLOYMENT_SWITCHES, DEPLOYMENT_SWITCHES } from '../installation/deployment-switches';
import { INSTALLATION_SETTINGS } from '../installation/installation-settings.registry';
import {
	ISettingsHubAreaView,
	ISettingsHubPage,
	ISettingsHubPageView,
	ISettingsHubSetting,
	ISettingsHubViewer,
	SettingsHubArea,
	SettingsHubAudience,
	SettingsHubCondition
} from './settings-hub.types';

function named(keys: readonly string[]): ISettingsHubSetting[] {
	return keys.map((key) => ({ key }));
}

function described(settings: Readonly<Record<string, string>>): ISettingsHubSetting[] {
	return Object.entries(settings).map(([key, description]) => ({ key, description }));
}

/** The fields of the file storage page, one set per storage provider. */
const FILE_STORAGE_SETTINGS = [
	'fileStorageProvider',
	'aws_access_key_id',
	'aws_secret_access_key',
	'aws_default_region',
	'aws_bucket',
	'wasabi_aws_access_key_id',
	'wasabi_aws_secret_access_key',
	'wasabi_aws_default_region',
	'wasabi_aws_service_url',
	'wasabi_aws_bucket',
	'wasabi_aws_force_path_style',
	'cloudinary_cloud_name',
	'cloudinary_api_key',
	'cloudinary_api_secret',
	'cloudinary_api_secure',
	'cloudinary_delivery_url',
	'digitalocean_access_key_id',
	'digitalocean_secret_access_key',
	'digitalocean_default_region',
	'digitalocean_service_url',
	'digitalocean_cdn_url'
];

/** The settings of the monitoring page, global and tenant: product analytics and error tracking. */
const MONITORING_SETTINGS = [
	'posthogEnabled',
	'posthogKey',
	'posthogHost',
	'posthogFlushInterval',
	'sentryEnabled',
	'sentryDsn',
	'jitsuEnabled',
	'jitsuHost',
	'jitsuWriteKey'
];

/** The variable of every switch the features page lists: the plugins' switches, then the core's own. */
const DEPLOYMENT_SWITCH_VARIABLES = [...DEPLOYMENT_SWITCHES, ...CORE_DEPLOYMENT_SWITCHES].map(
	(entry) => entry.environmentVariable
);

/**
 * The settings pages of the core, as the settings menu lists them and with its rules: the permissions any of which
 * opens a page, the feature that hides it while off, and the deployment condition it is shown under. The features
 * page also holds the section of the deployment switches, and the console adds its installation settings page.
 */
export const CORE_SETTINGS_PAGES: readonly ISettingsHubPage[] = [
	{
		key: 'settings-general',
		title: 'General',
		translationKey: 'MENU.GENERAL',
		area: SettingsHubArea.GENERAL,
		route: '/pages/settings/general',
		featureCode: FeatureEnum.FEATURE_SETTING,
		settings: described({
			theme: 'The interface theme of the signed-in user.',
			language: 'The interface language of the signed-in user.',
			layout: 'How lists are laid out for the signed-in user.',
			appLauncherPlacement: 'Where the app launcher sits.',
			tenantName: 'The name of the tenant.',
			tenantLogo: 'The logo of the tenant.',
			preferredUi: 'The interface the tenant prefers.'
		})
	},
	{
		key: 'settings-features',
		title: 'Features',
		translationKey: 'MENU.FEATURES',
		area: SettingsHubArea.GENERAL,
		route: '/pages/settings/features',
		permissions: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ALL_ORG_VIEW],
		settings: named(DEPLOYMENT_SWITCH_VARIABLES)
	},
	{
		key: 'settings-email-history',
		title: 'Email History',
		translationKey: 'MENU.EMAIL_HISTORY',
		area: SettingsHubArea.COMMUNICATION,
		route: '/pages/settings/email-history',
		permissions: [PermissionsEnum.VIEW_ALL_EMAILS],
		featureCode: FeatureEnum.FEATURE_EMAIL_HISTORY
	},
	{
		key: 'settings-email-templates',
		title: 'Email Templates',
		translationKey: 'MENU.EMAIL_TEMPLATES',
		area: SettingsHubArea.TEMPLATES,
		route: '/pages/settings/email-templates',
		permissions: [PermissionsEnum.VIEW_ALL_EMAIL_TEMPLATES],
		featureCode: FeatureEnum.FEATURE_EMAIL_TEMPLATE,
		settings: described({
			name: 'The name of an email template.',
			languageCode: 'The language of an email template.',
			subject: 'The subject of the email.',
			body: 'The body of the email.'
		})
	},
	{
		key: 'settings-accounting-templates',
		title: 'Accounting Templates',
		translationKey: 'MENU.ACCOUNTING_TEMPLATES',
		area: SettingsHubArea.TEMPLATES,
		route: '/pages/settings/accounting-templates',
		permissions: [PermissionsEnum.VIEW_ALL_ACCOUNTING_TEMPLATES],
		settings: described({
			templateType: 'The kind of accounting document a template prints.',
			languageCode: 'The language of an accounting template.',
			body: 'The body of an accounting template.'
		})
	},
	{
		key: 'settings-billing',
		title: 'Billing',
		translationKey: 'MENU.BILLING',
		area: SettingsHubArea.BILLING,
		route: '/pages/settings/billing',
		permissions: [PermissionsEnum.TENANT_SETTING],
		shownWhen: SettingsHubCondition.BILLING_ENABLED,
		settings: described({
			plan: 'The plan of the tenant.',
			paymentMethod: 'The card the plan is paid with.',
			invoices: 'The invoices of the plan.'
		})
	},
	{
		key: 'settings-file-storage',
		title: 'File storage',
		translationKey: 'MENU.FILE_STORAGE',
		area: SettingsHubArea.FILE_STORAGE,
		route: '/pages/settings/file-storage',
		permissions: [PermissionsEnum.FILE_STORAGE_VIEW],
		featureCode: FeatureEnum.FEATURE_FILE_STORAGE,
		settings: named(FILE_STORAGE_SETTINGS)
	},
	{
		key: 'settings-monitoring',
		title: 'Monitoring',
		translationKey: 'MENU.MONITORING',
		area: SettingsHubArea.MONITORING,
		route: '/pages/settings/monitoring',
		permissions: [PermissionsEnum.TENANT_SETTING],
		settings: named(MONITORING_SETTINGS)
	},
	{
		key: 'settings-sms-gateways',
		title: 'SMS Gateways',
		translationKey: 'MENU.SMS_GATEWAYS',
		area: SettingsHubArea.COMMUNICATION,
		route: '/pages/settings/sms-gateway',
		permissions: [PermissionsEnum.SMS_GATEWAY_VIEW],
		featureCode: FeatureEnum.FEATURE_SMS_GATEWAY,
		settings: described({
			provider: 'The text message providers switched on for the tenant.'
		})
	},
	{
		key: 'settings-custom-smtp',
		title: 'Custom SMTP',
		translationKey: 'MENU.CUSTOM_SMTP',
		area: SettingsHubArea.COMMUNICATION,
		route: '/pages/settings/custom-smtp',
		permissions: [PermissionsEnum.CUSTOM_SMTP_VIEW],
		featureCode: FeatureEnum.FEATURE_SMTP,
		settings: described({
			host: 'The address of the outgoing mail server.',
			port: 'The port of the outgoing mail server.',
			secure: 'Whether the connection to the mail server is encrypted.',
			username: 'The user name on the mail server.',
			password: 'The password on the mail server.',
			fromAddress: 'The address emails are sent from.'
		})
	},
	{
		key: 'settings-oauth-clients',
		title: 'OAuth Clients',
		translationKey: 'MENU.OAUTH_CLIENTS',
		area: SettingsHubArea.ACCESS,
		route: '/pages/settings/oauth-clients',
		permissions: [PermissionsEnum.OAUTH_CLIENT_VIEW],
		settings: described({
			name: 'The name of a client application.',
			description: 'What a client application is for.',
			clientType: 'Whether a client application keeps a secret.',
			allowedGrantTypes: 'How a client application obtains tokens.',
			pkceRequired: 'Whether a client application must prove each code exchange.',
			accessTokenTtl: 'How long an access token lives.',
			refreshTokenTtl: 'How long a refresh token lives.'
		})
	},
	{
		key: 'settings-api-tokens',
		title: 'API Tokens',
		translationKey: 'MENU.API_TOKENS',
		area: SettingsHubArea.ACCESS,
		route: '/pages/settings/api-tokens',
		shownWhen: SettingsHubCondition.USER_API_TOKENS_ENABLED,
		settings: described({
			name: 'The name of a personal token.',
			expiry: 'When a personal token expires.'
		})
	},
	{
		key: 'settings-whats-new',
		title: "What's New",
		translationKey: 'MENU.WHATS_NEW',
		area: SettingsHubArea.INSTALLATION,
		route: '/pages/settings/whats-new',
		audience: SettingsHubAudience.SUPER_ADMIN,
		settings: described({
			title: 'The title of an entry.',
			content: 'The text of an entry.',
			date: 'The date of an entry.',
			isFeature: 'Whether an entry announces a feature.',
			learnMoreUrl: 'Where an entry links to.'
		})
	},
	{
		key: 'settings-roles-permissions',
		title: 'Roles & Permissions',
		translationKey: 'MENU.ROLES',
		area: SettingsHubArea.ACCESS,
		route: '/pages/settings/roles-permissions',
		permissions: [PermissionsEnum.CHANGE_ROLES_PERMISSIONS],
		featureCode: FeatureEnum.FEATURE_ROLES_PERMISSION,
		settings: described({
			role: 'The roles of the tenant.',
			permission: 'What each role may do.'
		})
	},
	{
		key: 'settings-danger-zone',
		title: 'Danger Zone',
		translationKey: 'MENU.DANGER_ZONE',
		area: SettingsHubArea.ACCESS,
		route: '/pages/settings/danger-zone',
		permissions: [PermissionsEnum.ACCESS_DELETE_ACCOUNT, PermissionsEnum.ACCESS_DELETE_ALL_DATA],
		settings: described({
			deleteAccount: 'Delete the account of the signed-in user.',
			deleteAllData: 'Delete every record of the tenant.'
		})
	},
	{
		key: 'admin-installation',
		title: 'Installation settings',
		area: SettingsHubArea.INSTALLATION,
		route: '/pages/settings/administration/installation',
		permissions: [PermissionsEnum.GLOBAL_SETTING],
		audience: SettingsHubAudience.OPERATOR,
		settings: named(INSTALLATION_SETTINGS.map((definition) => definition.key))
	}
];

/**
 * A plugin's name for people: its class name in words, without the `Plugin` suffix.
 *
 * @param className The plugin's class name, such as `AdminConsolePlugin`.
 */
export function pluginTitle(className: string): string {
	const withoutSuffix = className.replace(/Plugin$/, '');
	return withoutSuffix.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

/**
 * Who may see that a plugin is loaded: the tenants its own feature is on for, or, for a plugin that declares no
 * feature, the operator of the installation alone. Which plugins a process loaded is the installation's to know, as
 * the deployment switches are: a tenant admin sees a plugin's section only while its feature is on for the tenant.
 */
function pluginAudience(
	plugin: DynamicModule | Type<unknown>
): Pick<ISettingsHubPage, 'featureCode'> | Pick<ISettingsHubPage, 'audience'> {
	const featureCode = getFeaturesFromPlugins([plugin])[0]?.code;
	if (featureCode) {
		return { featureCode };
	}
	return { audience: SettingsHubAudience.OPERATOR };
}

/**
 * The section of a plugin's own settings: their names and descriptions, never a value or a default. They are read
 * and written through the tenant settings, so the section is for holders of `TENANT_SETTING`, and only while the
 * plugin's own feature is on for their tenant; a plugin without a feature is the operator's alone.
 */
function pluginSettingsPage(plugin: DynamicModule | Type<unknown>): ISettingsHubPage | null {
	const declared = getSettingsFromPlugins([plugin]);
	if (declared.length === 0) {
		return null;
	}
	const className = pluginClassName(plugin);
	return {
		key: `plugin.${className}`,
		title: pluginTitle(className),
		area: SettingsHubArea.PLUGINS,
		permissions: [PermissionsEnum.TENANT_SETTING],
		...pluginAudience(plugin),
		plugin: className,
		settings: declared.map(({ key, description }) => ({ key, description }))
	};
}

/** The settings sections of the plugins a process loaded, one per plugin that declares settings. */
export function pluginSettingsPages(plugins: ReadonlyArray<DynamicModule | Type<unknown>>): ISettingsHubPage[] {
	return plugins.map((plugin) => pluginSettingsPage(plugin)).filter((page) => page !== null);
}

function meetsPermissions(page: ISettingsHubPage, viewer: ISettingsHubViewer): boolean {
	const permissions = page.permissions ?? [];
	if (permissions.length === 0) {
		return true;
	}
	return viewer.hasAnyPermission(permissions);
}

function meetsFeature(page: ISettingsHubPage, viewer: ISettingsHubViewer): boolean {
	if (!page.featureCode) {
		return true;
	}
	return viewer.isFeatureEnabled(page.featureCode);
}

function meetsAudience(page: ISettingsHubPage, viewer: ISettingsHubViewer): boolean {
	if (page.audience === SettingsHubAudience.OPERATOR) {
		return viewer.operates;
	}
	if (page.audience === SettingsHubAudience.SUPER_ADMIN) {
		return viewer.isSuperAdmin;
	}
	return true;
}

/** Whether the user may open the page: its permissions, its feature and its audience. */
export function isPageVisible(page: ISettingsHubPage, viewer: ISettingsHubViewer): boolean {
	const permitted = meetsPermissions(page, viewer);
	const featured = meetsFeature(page, viewer);
	const addressed = meetsAudience(page, viewer);
	return permitted && featured && addressed;
}

function contains(text: string | undefined, query: string): boolean {
	return (text ?? '').toLowerCase().includes(query);
}

function pageNameMatches(page: ISettingsHubPage, query: string): boolean {
	const names = [page.key, page.title, page.translationKey, page.area, page.plugin];
	return names.some((name) => contains(name, query));
}

function settingMatches(setting: ISettingsHubSetting, query: string): boolean {
	const byKey = contains(setting.key, query);
	const byDescription = contains(setting.description, query);
	return byKey || byDescription;
}

function viewOf(page: ISettingsHubPage, settings: readonly ISettingsHubSetting[]): ISettingsHubPageView {
	return {
		key: page.key,
		title: page.title,
		translationKey: page.translationKey ?? null,
		area: page.area,
		route: page.route ?? null,
		plugin: page.plugin ?? null,
		shownWhen: page.shownWhen ?? null,
		settings: settings.map((setting) => ({ ...setting }))
	};
}

/**
 * A page as a search answers it: whole when its name matches, with only the matching settings when some of its
 * settings do, and not at all otherwise.
 */
function searchedPage(page: ISettingsHubPage, query: string): ISettingsHubPageView | null {
	const settings = page.settings ?? [];
	if (query === '' || pageNameMatches(page, query)) {
		return viewOf(page, settings);
	}
	const matching = settings.filter((setting) => settingMatches(setting, query));
	if (matching.length === 0) {
		return null;
	}
	return viewOf(page, matching);
}

/**
 * The pages a user may open that match the search, by name or by the settings they hold.
 *
 * @param pages Every page of the hub.
 * @param viewer The user.
 * @param query The search; none lists every page.
 */
export function visiblePages(
	pages: readonly ISettingsHubPage[],
	viewer: ISettingsHubViewer,
	query?: string
): ISettingsHubPageView[] {
	const normalized = (query ?? '').trim().toLowerCase();
	const visible = pages.filter((page) => isPageVisible(page, viewer));
	return visible.map((page) => searchedPage(page, normalized)).filter((view) => view !== null);
}

/** The pages by area, in the order the areas are declared, each area in the order of its pages. */
export function groupByArea(pages: readonly ISettingsHubPageView[]): ISettingsHubAreaView[] {
	const areas = Object.values(SettingsHubArea);
	const grouped = areas.map((area) => ({ area, pages: pages.filter((page) => page.area === area) }));
	return grouped.filter((group) => group.pages.length > 0);
}

/**
 * Every settings page the hub lists: the core's pages and the console's, the pages registered by other console
 * modules, and one section per loaded plugin that declares settings.
 */
@Injectable()
export class SettingsHubRegistry {
	private readonly registered: ISettingsHubPage[] = [...CORE_SETTINGS_PAGES];

	/**
	 * Adds pages to the hub.
	 *
	 * @throws Error when a page's key is already registered: two pages under one key would hide each other.
	 */
	register(...pages: ISettingsHubPage[]): void {
		for (const page of pages) {
			const isTaken = this.registered.some((candidate) => candidate.key === page.key);
			if (isTaken) {
				throw new Error(`The settings hub already lists a page "${page.key}".`);
			}
			this.registered.push(page);
		}
	}

	/**
	 * @param plugins The plugins the process loaded.
	 * @returns The registered pages, then the plugins' settings sections.
	 */
	pages(plugins: ReadonlyArray<DynamicModule | Type<unknown>>): ISettingsHubPage[] {
		return [...this.registered, ...pluginSettingsPages(plugins)];
	}
}
