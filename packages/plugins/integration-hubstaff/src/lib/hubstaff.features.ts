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
 * The feature code, as the platform feature enum: a contributed code is unioned into the closed catalogue at
 * bootstrap, so it is an ordinary string by the time a guard reads it.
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
