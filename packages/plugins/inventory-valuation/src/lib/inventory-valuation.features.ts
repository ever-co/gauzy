import { PluginFeatureContribution } from '@gauzy/plugin';

/** The feature codes this plugin contributes. */
export const InventoryValuationFeature = {
	FEATURE_INVENTORY_VALUATION: 'FEATURE_INVENTORY_VALUATION'
} as const;

/** The inventory module code valuation requires, written as text so this plugin does not import the inventory one. */
const FEATURE_INVENTORY = 'FEATURE_INVENTORY';

/** The catalogue row of `FEATURE_INVENTORY_VALUATION`, as the core catalogue and the plugin's seed write it. */
export const INVENTORY_VALUATION_FEATURE_ROW = {
	name: 'Stock valuation',
	code: InventoryValuationFeature.FEATURE_INVENTORY_VALUATION,
	description: 'Valuation layers, costing methods, landed cost, stock closing and integrity checks.',
	image: null,
	link: 'pages/inventory/valuation',
	status: 'info',
	icon: 'pricetags-outline'
} as const;

/**
 * The feature catalogue this plugin contributes. Off by default: with it off no layer, posting or value is written
 * or shown, and inventory accepts and refuses exactly what it does without the plugin.
 */
export const INVENTORY_VALUATION_FEATURES: PluginFeatureContribution[] = [
	{
		code: INVENTORY_VALUATION_FEATURE_ROW.code,
		name: INVENTORY_VALUATION_FEATURE_ROW.name,
		description: INVENTORY_VALUATION_FEATURE_ROW.description,
		icon: INVENTORY_VALUATION_FEATURE_ROW.icon,
		link: INVENTORY_VALUATION_FEATURE_ROW.link,
		defaultEnabled: false,
		dependsOn: [FEATURE_INVENTORY]
	}
];
