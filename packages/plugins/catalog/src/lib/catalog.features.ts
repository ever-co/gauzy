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

/**
 * The feature codes this plugin gates its endpoints with.
 *
 * `CATALOG` is read on every catalogue controller. Tenants that held catalogue rows when the guard arrived have it
 * switched on by `EnableCatalogForActiveTenants1791000022140`, and a new tenant gets it on by default.
 *
 * `ITEM_MASTER` is read beside it on the controllers of the item master (brands, manufacturers, item attributes and
 * their values). It is off by default, so those routes answer `404` until an organization switches it on.
 */
export const CatalogFeatures = {
	CATALOG: feature('FEATURE_CATALOG'),
	ITEM_MASTER: feature('FEATURE_ITEM_MASTER')
} as const;

/**
 * The feature flags the catalog plugin contributes.
 *
 * `FEATURE_CATALOG` is on by default: publishing an extended product row is the first thing a tenant
 * does, and the tables it writes already exist. The finer-grained flags default off, so that loading
 * the plugin never changes what an existing installation serves.
 */
export const CATALOG_FEATURES: PluginFeatureContribution[] = [
	{
		code: 'FEATURE_CATALOG',
		name: 'Catalog',
		description:
			'Product and collection publication, variant facets, relations and the catalog bulk endpoint.',
		icon: 'shopping-bag-outline',
		defaultEnabled: true
	},
	{
		code: 'FEATURE_DATA_EXPORT',
		name: 'Data export',
		description: 'Streaming exports of the catalog and of the order documents.',
		icon: 'download-outline',
		defaultEnabled: false,
		dependsOn: ['FEATURE_CATALOG']
	},
	{
		code: 'FEATURE_BULK_API',
		name: 'Bulk API',
		description: 'The batch authoring endpoints.',
		icon: 'layers-outline',
		defaultEnabled: false,
		dependsOn: ['FEATURE_CATALOG']
	},
	{
		code: 'FEATURE_ITEM_MASTER',
		name: 'Item master',
		description: 'Item kinds, brands, inherited defaults, barcodes, attributes and bundles.',
		icon: 'grid-outline',
		defaultEnabled: false,
		dependsOn: ['FEATURE_CATALOG']
	}
];
