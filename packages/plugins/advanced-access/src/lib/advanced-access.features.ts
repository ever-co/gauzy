import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * One catalogue row of the plugin, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export interface IAdvancedAccessFeatureRow {
	readonly name: string;
	readonly code: string;
	readonly description: string;
	readonly image: null;
	readonly link: string;
	readonly status: string;
	readonly icon: string;
}

export const ADVANCED_ACCESS_FEATURE_ROW: IAdvancedAccessFeatureRow = {
	name: 'Advanced access control',
	code: 'FEATURE_ADVANCED_ACCESS',
	description:
		'Role bundles, access profiles, field rules, sharing, user types, sign-in and key policies and the audit trail.',
	image: null,
	link: 'pages/settings/security',
	status: 'info',
	icon: 'shield-outline'
};

export const ACCESS_RECORD_RULES_FEATURE_ROW: IAdvancedAccessFeatureRow = {
	name: 'Record access rules',
	code: 'FEATURE_ACCESS_RECORD_RULES',
	description: 'Rules on which records of a type each audience reads and changes, and user restrictions.',
	image: null,
	link: 'pages/settings/security/record-rules',
	status: 'info',
	icon: 'lock-outline'
};

export const ACCESS_DIRECTORY_FEATURE_ROW: IAdvancedAccessFeatureRow = {
	name: 'Directory sign-in and provisioning',
	code: 'FEATURE_ACCESS_DIRECTORY',
	description: 'Identity providers of the tenant, directory sync and the provisioning of users from them.',
	image: null,
	link: 'pages/settings/security/identity-providers',
	status: 'info',
	icon: 'people-outline'
};

export const ACCESS_PRIVACY_FEATURE_ROW: IAdvancedAccessFeatureRow = {
	name: 'Personal data requests and retention',
	code: 'FEATURE_ACCESS_PRIVACY',
	description: 'Data copy and erasure requests, retention policies, legal holds and data residency.',
	image: null,
	link: 'pages/settings/security/privacy',
	status: 'info',
	icon: 'eye-off-outline'
};

/** The four rows, the main feature first. */
export const ADVANCED_ACCESS_FEATURE_ROWS: readonly IAdvancedAccessFeatureRow[] = [
	ADVANCED_ACCESS_FEATURE_ROW,
	ACCESS_RECORD_RULES_FEATURE_ROW,
	ACCESS_DIRECTORY_FEATURE_ROW,
	ACCESS_PRIVACY_FEATURE_ROW
];

/**
 * The feature code as the platform feature enum. The compiled enum belongs to the platform: a contributed code is
 * unioned into the catalogue at bootstrap, so it is an ordinary string by the time a guard reads it.
 *
 * @param code The feature code.
 * @returns The code, typed as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/**
 * The feature codes the plugin's routes are gated with through `@FeatureFlag`: every route with `ADVANCED_ACCESS`,
 * and the routes of record rules, directories and privacy with their own code as well.
 */
export const AdvancedAccessFeatures = {
	ADVANCED_ACCESS: feature(ADVANCED_ACCESS_FEATURE_ROW.code),
	RECORD_RULES: feature(ACCESS_RECORD_RULES_FEATURE_ROW.code),
	DIRECTORY: feature(ACCESS_DIRECTORY_FEATURE_ROW.code),
	PRIVACY: feature(ACCESS_PRIVACY_FEATURE_ROW.code)
} as const;

/** The contribution of one row, off by default. */
function contributionOf(row: IAdvancedAccessFeatureRow, dependsOn: string[]): PluginFeatureContribution {
	return {
		code: row.code,
		name: row.name,
		description: row.description,
		icon: row.icon,
		link: row.link,
		defaultEnabled: false,
		dependsOn
	};
}

const ON_ITS_OWN: string[] = [];
const WITHIN_ADVANCED_ACCESS: string[] = [ADVANCED_ACCESS_FEATURE_ROW.code];

/**
 * The features this plugin contributes, each off by default: until a tenant switches them on, no route of the plugin
 * answers it, and every existing role, permission, sign-in and credential route answers as before. The three areas
 * depend on the main feature.
 */
export const ADVANCED_ACCESS_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	contributionOf(ADVANCED_ACCESS_FEATURE_ROW, ON_ITS_OWN),
	contributionOf(ACCESS_RECORD_RULES_FEATURE_ROW, WITHIN_ADVANCED_ACCESS),
	contributionOf(ACCESS_DIRECTORY_FEATURE_ROW, WITHIN_ADVANCED_ACCESS),
	contributionOf(ACCESS_PRIVACY_FEATURE_ROW, WITHIN_ADVANCED_ACCESS)
];
