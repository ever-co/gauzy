import { FeatureEnum } from '@gauzy/contracts';
import type { MigrationFeatureRow } from '@gauzy/core';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of fixed assets, the one the platform's feature catalogue holds for a fresh installation; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const FIXED_ASSETS_FEATURE_ROW: MigrationFeatureRow = {
	name: 'Fixed assets',
	code: 'FEATURE_FIXED_ASSETS',
	description: 'The asset register, depreciation, movements, repairs, disposals, maintenance and audits.',
	image: null,
	link: 'pages/accounting/assets/register',
	status: 'info',
	icon: 'cube-outline'
};

/**
 * The feature code every route of the plugin is gated with through `@FeatureFlag`.
 *
 * The compiled feature enum belongs to the platform: a contributed code is unioned into the catalogue at bootstrap, so
 * it is an ordinary string by the time a guard reads it.
 */
export const FixedAssetsFeatures = {
	FIXED_ASSETS: FIXED_ASSETS_FEATURE_ROW.code as FeatureEnum
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it, and equipment and its lending work as before. It works without accounting.
 */
export const FIXED_ASSETS_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: FIXED_ASSETS_FEATURE_ROW.code,
		name: FIXED_ASSETS_FEATURE_ROW.name,
		description: FIXED_ASSETS_FEATURE_ROW.description,
		icon: FIXED_ASSETS_FEATURE_ROW.icon,
		link: FIXED_ASSETS_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
