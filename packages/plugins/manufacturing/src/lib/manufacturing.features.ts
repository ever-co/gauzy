import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * Presents a feature code of this plugin as a platform feature code.
 *
 * @param code The feature code.
 * @returns The code, as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/** The feature every manufacturing route, field, menu entry, tool and job is gated by. */
export const ManufacturingFeatures = {
	MANUFACTURING: feature('FEATURE_MANUFACTURING')
} as const;

/** The row of the feature in the platform's feature catalogue, as the fresh-install seed writes it. */
export const MANUFACTURING_FEATURE_ROW = {
	name: 'Manufacturing',
	code: 'FEATURE_MANUFACTURING',
	description: 'Bills of materials, operations, routings and what each item costs to make.',
	image: null,
	link: 'pages/manufacturing/structures',
	status: 'info',
	icon: 'layers-outline'
} as const;

/**
 * The feature this plugin contributes. Off by default: loading the plugin changes nothing for any tenant until an
 * administrator switches it on. A structure is made of catalog items, so the catalog has to be on as well.
 */
export const MANUFACTURING_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: MANUFACTURING_FEATURE_ROW.code,
		name: MANUFACTURING_FEATURE_ROW.name,
		description: MANUFACTURING_FEATURE_ROW.description,
		icon: MANUFACTURING_FEATURE_ROW.icon,
		link: MANUFACTURING_FEATURE_ROW.link,
		defaultEnabled: false,
		dependsOn: ['FEATURE_CATALOG']
	}
];
