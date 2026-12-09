import { ITEM_DUPLICATE_DEFAULT_THRESHOLD, ItemDefaultField, ItemKind } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The setting keys this plugin declares. */
export const CATALOG_SETTING_KEYS = {
	CODE_SERIES: 'catalog.codeSeries',
	VARIANT_CODE_SEPARATOR: 'catalog.variantCodeSeparator',
	INHERITED_FIELDS: 'catalog.inheritedFields',
	DUPLICATE_THRESHOLD: 'catalog.duplicateThreshold',
	REQUIRED_FIELDS: 'catalog.requiredFields',
	STOCK_QUANTITY_ON_SELLING_LINES: 'catalog.stockQuantityOverride.selling',
	STOCK_QUANTITY_ON_BUYING_LINES: 'catalog.stockQuantityOverride.buying',
	STOCK_QUANTITY_ON_STOCK_LINES: 'catalog.stockQuantityOverride.stock',
	DEFAULT_KINDS: 'catalog.defaultKinds',
	DEFAULT_STOCK_LOCATION: 'catalog.default.stockLocationId',
	DEFAULT_SALES_UNIT: 'catalog.default.salesUnitId',
	DEFAULT_PURCHASE_UNIT: 'catalog.default.purchaseUnitId',
	DEFAULT_TAX_CATEGORY: 'catalog.default.taxCategoryId',
	DEFAULT_MIN_ORDER_QUANTITY: 'catalog.default.minOrderQuantity',
	DEFAULT_ORDER_MULTIPLE: 'catalog.default.orderMultiple',
	DEFAULT_LEAD_TIME: 'catalog.default.leadTimeDays',
	UNIQUE_CODES: 'catalog.uniqueCodes',
	PROTECT_REFERENCED_ITEMS: 'catalog.protectReferencedItems',
	LOCK_MOVED_ITEMS: 'catalog.lockMovedItems',
	TEMPLATES_OFF_DOCUMENTS: 'catalog.templatesOffDocuments',
	LOCK_TRADED_CODES: 'catalog.lockTradedCodes',
	NAME_FROM_CODE: 'catalog.nameFromCode',
	CLEAN_DESCRIPTIONS: 'catalog.cleanDescriptions'
} as const;

/**
 * The setting that holds the organization's value of each item default. The supplier has no organization value:
 * an item without a preferred supplier term takes it from its brand or groups only.
 */
export const CATALOG_ORGANIZATION_DEFAULT_SETTING: Readonly<
	Record<Exclude<ItemDefaultField, ItemDefaultField.SUPPLIER>, string>
> = Object.freeze({
	[ItemDefaultField.STOCK_LOCATION]: CATALOG_SETTING_KEYS.DEFAULT_STOCK_LOCATION,
	[ItemDefaultField.SALES_UNIT]: CATALOG_SETTING_KEYS.DEFAULT_SALES_UNIT,
	[ItemDefaultField.PURCHASE_UNIT]: CATALOG_SETTING_KEYS.DEFAULT_PURCHASE_UNIT,
	[ItemDefaultField.TAX_CATEGORY]: CATALOG_SETTING_KEYS.DEFAULT_TAX_CATEGORY,
	[ItemDefaultField.MIN_ORDER_QUANTITY]: CATALOG_SETTING_KEYS.DEFAULT_MIN_ORDER_QUANTITY,
	[ItemDefaultField.ORDER_MULTIPLE]: CATALOG_SETTING_KEYS.DEFAULT_ORDER_MULTIPLE,
	[ItemDefaultField.LEAD_TIME]: CATALOG_SETTING_KEYS.DEFAULT_LEAD_TIME
});

/** A setting an organization sets for itself, or takes from the tenant. */
function organizationSetting(
	key: string,
	type: PluginSettingContribution['type'],
	description: string,
	defaultValue?: unknown
): PluginSettingContribution {
	return { key, type, default: defaultValue, scope: 'ORGANIZATION', description };
}

/** An organization switch that starts off. */
function organizationSwitch(key: string, description: string): PluginSettingContribution {
	return organizationSetting(key, 'boolean', description, false);
}

/**
 * The settings this plugin declares, resolved through the platform settings store. Each default keeps today's
 * behavior: codes stay as sent and may repeat, variants keep their own values, a new item is sold and purchased,
 * no organization default applies, and every stricter rule is off.
 */
export const CATALOG_SETTINGS: PluginSettingContribution[] = [
	organizationSetting(
		CATALOG_SETTING_KEYS.CODE_SERIES,
		'string',
		'The number series that fills a blank item code. Empty leaves the code as sent.'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.VARIANT_CODE_SEPARATOR,
		'string',
		'Placed between the template code and each value abbreviation in a generated variant code.',
		'-'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.INHERITED_FIELDS,
		'string[]',
		'The fields variants take from their template and keep in sync with it. Empty, every variant keeps its own values.',
		[]
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DUPLICATE_THRESHOLD,
		'number',
		'Name similarity, from 0 to 1, above which a new item is reported as a likely duplicate of a live item.',
		ITEM_DUPLICATE_DEFAULT_THRESHOLD
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.REQUIRED_FIELDS,
		'string[]',
		'What an item needs to count as complete: IMAGE, TRANSLATION, BARCODE, WEIGHT, PRICE or DESCRIPTION. Empty requires none.',
		[]
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.STOCK_QUANTITY_ON_SELLING_LINES,
		'Accept a stock quantity typed on a selling document line instead of the one its unit conversion gives.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.STOCK_QUANTITY_ON_BUYING_LINES,
		'Accept a stock quantity typed on a buying document line instead of the one its unit conversion gives.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.STOCK_QUANTITY_ON_STOCK_LINES,
		'Accept a stock quantity typed on a stock document line instead of the one its unit conversion gives.'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DEFAULT_KINDS,
		'string[]',
		'The kinds a new item gets. By default it is sold and purchased.',
		[ItemKind.SOLD, ItemKind.PURCHASED]
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DEFAULT_STOCK_LOCATION,
		'string',
		'The stock location of an item whose brand and groups set none.'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DEFAULT_SALES_UNIT,
		'string',
		'The sales unit of an item when the item, its brand and its groups set none.'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DEFAULT_PURCHASE_UNIT,
		'string',
		'The purchase unit of an item when the item, its brand and its groups set none.'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DEFAULT_TAX_CATEGORY,
		'string',
		'The tax category of an item when the item, its brand and its groups set none.'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DEFAULT_MIN_ORDER_QUANTITY,
		'number',
		'The minimum order quantity of an item when the item, its brand and its groups set none.'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DEFAULT_ORDER_MULTIPLE,
		'number',
		'The order multiple of an item when the item, its brand and its groups set none.'
	),
	organizationSetting(
		CATALOG_SETTING_KEYS.DEFAULT_LEAD_TIME,
		'number',
		'The lead time in days of an item when its supplier, the item, its brand and its groups set none.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.UNIQUE_CODES,
		'Refuse an item code another live item of the organization holds, and list the existing duplicates for review without changing them. Off, codes may repeat.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.PROTECT_REFERENCED_ITEMS,
		'Refuse to delete an item a document line, a stock movement or a price refers to, and offer archiving instead. Off, it is deleted after a confirmation.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.LOCK_MOVED_ITEMS,
		'Refuse turning stock tracking off, or changing the stock unit, while the variants of an item have stock movements. Off, the change is saved after a warning.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.TEMPLATES_OFF_DOCUMENTS,
		'Keep an item with variants off document lines and stock, so pickers ask for one of its variants. Off, it stays usable on document lines.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.LOCK_TRADED_CODES,
		'Ask for the merge permission to change the code of an item that appears on transactions. Off, the permission that edits items is enough.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.NAME_FROM_CODE,
		'Fill a blank item name from its code. Off, the name is stored as sent.'
	),
	organizationSwitch(
		CATALOG_SETTING_KEYS.CLEAN_DESCRIPTIONS,
		'Remove scripts, event handlers and embedded frames from rich descriptions before they are stored. Off, descriptions are stored as sent.'
	)
];
