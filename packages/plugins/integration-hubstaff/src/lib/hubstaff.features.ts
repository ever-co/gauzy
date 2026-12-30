import type { FeatureEnum } from '@gauzy/contracts';
import type { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of Hubstaff sync runs. The plugin's seed migration writes it on an installation whose catalogue
 * predates the feature.
 */
export const HUBSTAFF_SYNC_RUNS_FEATURE_ROW = {
	name: 'Hubstaff sync runs',
	code: 'FEATURE_HUBSTAFF_SYNC_RUNS',
	description:
		'Hubstaff imports that run in the background, with options per connection, progress, issues and a preview.',
	image: null,
	link: 'pages/integrations/hubstaff',
	status: 'info',
	icon: 'sync-outline'
} as const;

/**
 * The feature code, typed as the platform's feature enum. That enum does not list a code a plugin contributes, and
 * nothing adds it at run time: the cast only lets the code through where `@FeatureFlag` and the catalogue's input
 * take the enum. `FeatureFlagGuard` reads it from the route as a string and finds its row in the catalogue by code.
 */
export const HubstaffFeatures = {
	SYNC_RUNS: HUBSTAFF_SYNC_RUNS_FEATURE_ROW.code as unknown as FeatureEnum
} as const;

/**
 * The feature this plugin contributes. Off by default: with it off no sync-state or run route answers a tenant, and
 * the Hubstaff page imports as before.
 */
export const HUBSTAFF_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: HUBSTAFF_SYNC_RUNS_FEATURE_ROW.code,
		name: HUBSTAFF_SYNC_RUNS_FEATURE_ROW.name,
		description: HUBSTAFF_SYNC_RUNS_FEATURE_ROW.description,
		icon: HUBSTAFF_SYNC_RUNS_FEATURE_ROW.icon,
		link: HUBSTAFF_SYNC_RUNS_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
