/** The areas the settings hub groups its pages in. */
export enum SettingsHubArea {
	GENERAL = 'GENERAL',
	ACCESS = 'ACCESS',
	COMMUNICATION = 'COMMUNICATION',
	TEMPLATES = 'TEMPLATES',
	FILE_STORAGE = 'FILE_STORAGE',
	MONITORING = 'MONITORING',
	BILLING = 'BILLING',
	INSTALLATION = 'INSTALLATION',
	PLUGINS = 'PLUGINS'
}

/** Who a page is for beyond the permissions it names. */
export enum SettingsHubAudience {
	/** Holders of the super admin role. */
	SUPER_ADMIN = 'SUPER_ADMIN',
	/** The operator of the installation, by the rule of its global settings. */
	OPERATOR = 'OPERATOR'
}

/**
 * A deployment condition the settings menu shows a page under. The client resolves it from what it loads at start
 * already, as the settings menu does.
 */
export enum SettingsHubCondition {
	BILLING_ENABLED = 'BILLING_ENABLED',
	USER_API_TOKENS_ENABLED = 'USER_API_TOKENS_ENABLED'
}

/** A setting a page holds: its name, never its value. */
export interface ISettingsHubSetting {
	readonly key: string;
	readonly description?: string;
}

/** A page the settings hub lists. */
export interface ISettingsHubPage {
	readonly key: string;
	readonly title: string;
	readonly translationKey?: string;
	readonly area: SettingsHubArea;
	/** The page to open; none for the settings a plugin declares, which are read through the tenant settings. */
	readonly route?: string;
	/** Shown to holders of any of them; to every user when none is named. */
	readonly permissions?: readonly string[];
	/** Shown only while the feature is on for the user's tenant. */
	readonly featureCode?: string;
	readonly audience?: SettingsHubAudience;
	readonly shownWhen?: SettingsHubCondition;
	/** The plugin that declares the settings, by class name. */
	readonly plugin?: string;
	readonly settings?: readonly ISettingsHubSetting[];
}

/** What the hub knows of the user it answers. */
export interface ISettingsHubViewer {
	hasAnyPermission(permissions: readonly string[]): boolean;
	isFeatureEnabled(code: string): boolean;
	readonly isSuperAdmin: boolean;
	readonly operates: boolean;
}

/** One page as the hub answers it. */
export interface ISettingsHubPageView {
	key: string;
	title: string;
	translationKey: string | null;
	area: SettingsHubArea;
	route: string | null;
	plugin: string | null;
	shownWhen: SettingsHubCondition | null;
	settings: ISettingsHubSetting[];
}

export interface ISettingsHubAreaView {
	area: SettingsHubArea;
	pages: ISettingsHubPageView[];
}

/** The settings hub of one user: the pages they may open, by area. */
export interface ISettingsHubView {
	areas: ISettingsHubAreaView[];
}
