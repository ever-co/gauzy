import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the feature, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates it.
 */
export const AUTOMATIONS_FEATURE_ROW = {
	name: 'Automations',
	code: 'FEATURE_AUTOMATIONS',
	description: 'Reminders people set for themselves and for others, on their own or about a record.',
	image: null,
	link: 'settings/features',
	status: 'info',
	icon: 'flash-outline'
} as const;

/**
 * The feature code as the platform feature enum. The compiled enum belongs to the platform: a contributed code is
 * unioned into the catalogue at bootstrap, so it is an ordinary string by the time a guard reads it.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/** The feature code the plugin's new routes are gated with through `@FeatureFlag`; the task rules keep theirs ungated. */
export const AutomationsFeatures = {
	AUTOMATIONS: feature(AUTOMATIONS_FEATURE_ROW.code)
} as const;

/** The feature this plugin contributes, off by default: until a tenant switches it on, `/api/reminders` answers 404. */
export const AUTOMATIONS_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: AUTOMATIONS_FEATURE_ROW.code,
		name: AUTOMATIONS_FEATURE_ROW.name,
		description: AUTOMATIONS_FEATURE_ROW.description,
		icon: AUTOMATIONS_FEATURE_ROW.icon,
		link: AUTOMATIONS_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
