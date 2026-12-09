import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the feature, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const ORGANIZATION_STRUCTURE_FEATURE_ROW = {
	name: 'Organization structure',
	code: 'FEATURE_ORGANIZATION_STRUCTURE',
	description: 'Company profiles, group trees, inherited defaults and records shared across organizations.',
	image: null,
	link: 'pages/organizations/tree',
	status: 'info',
	icon: 'layers-outline'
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

/** The feature code every organization structure route is gated with through `@FeatureFlag`. */
export const OrganizationStructureFeatures = {
	ORGANIZATION_STRUCTURE: feature(ORGANIZATION_STRUCTURE_FEATURE_ROW.code)
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it and every organization page, route and setting answers as before.
 */
export const ORGANIZATION_STRUCTURE_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: ORGANIZATION_STRUCTURE_FEATURE_ROW.code,
		name: ORGANIZATION_STRUCTURE_FEATURE_ROW.name,
		description: ORGANIZATION_STRUCTURE_FEATURE_ROW.description,
		icon: ORGANIZATION_STRUCTURE_FEATURE_ROW.icon,
		link: ORGANIZATION_STRUCTURE_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
