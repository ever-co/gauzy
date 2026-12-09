import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the feature, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const INTEGRATION_HUB_FEATURE_ROW = {
	name: 'Integration hub',
	code: 'FEATURE_INTEGRATION_HUB',
	description: 'Webhook screens, event and API catalogues, inbound endpoints, connected accounts and the call log.',
	image: null,
	link: 'pages/integrations',
	status: 'info',
	icon: 'link-2-outline'
} as const;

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

/** The feature code every integration hub route is gated with through `@FeatureFlag`. */
export const IntegrationHubFeatures = {
	INTEGRATION_HUB: feature(INTEGRATION_HUB_FEATURE_ROW.code)
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it, and every existing webhook, integration, gallery and integration page answers as before.
 */
export const INTEGRATION_HUB_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: INTEGRATION_HUB_FEATURE_ROW.code,
		name: INTEGRATION_HUB_FEATURE_ROW.name,
		description: INTEGRATION_HUB_FEATURE_ROW.description,
		icon: INTEGRATION_HUB_FEATURE_ROW.icon,
		link: INTEGRATION_HUB_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
