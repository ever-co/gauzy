import { ItemDefaultField, ItemKind } from '@gauzy/contracts';
import { getSettingsFromPlugins } from '@gauzy/plugin';
import { CatalogPlugin } from './catalog.plugin';
import { CATALOG_ORGANIZATION_DEFAULT_SETTING, CATALOG_SETTING_KEYS, CATALOG_SETTINGS } from './catalog.settings';

/**
 * The catalogue settings are declarations of this plugin, read through the platform settings store. Nothing reads them
 * yet, and their defaults keep what an organization that set nothing gets today.
 */

const KEYS = Object.values(CATALOG_SETTING_KEYS);

const STRICTER_RULES = [
	CATALOG_SETTING_KEYS.UNIQUE_CODES,
	CATALOG_SETTING_KEYS.PROTECT_REFERENCED_ITEMS,
	CATALOG_SETTING_KEYS.LOCK_MOVED_ITEMS,
	CATALOG_SETTING_KEYS.TEMPLATES_OFF_DOCUMENTS,
	CATALOG_SETTING_KEYS.LOCK_TRADED_CODES,
	CATALOG_SETTING_KEYS.NAME_FROM_CODE,
	CATALOG_SETTING_KEYS.CLEAN_DESCRIPTIONS
];

/** The declared default of each setting, by key. */
function defaultsByKey(): Record<string, unknown> {
	return Object.fromEntries(CATALOG_SETTINGS.map((setting) => [setting.key, setting.default]));
}

describe('catalog settings', () => {
	it('declares every catalogue setting through the plugin, once, per organization and described', () => {
		expect(getSettingsFromPlugins([CatalogPlugin])).toEqual(CATALOG_SETTINGS);
		expect(CATALOG_SETTINGS.map((setting) => setting.key).sort()).toEqual([...KEYS].sort());
		for (const setting of CATALOG_SETTINGS) {
			expect(setting.scope).toBe('ORGANIZATION');
			expect(setting.description?.length).toBeGreaterThan(0);
		}
	});

	it('keeps every stricter rule off', () => {
		const defaults = defaultsByKey();

		for (const key of STRICTER_RULES) {
			expect(defaults[key]).toBe(false);
		}
	});

	it("gives an organization that set nothing today's behavior", () => {
		expect(defaultsByKey()).toEqual({
			[CATALOG_SETTING_KEYS.CODE_SERIES]: undefined,
			[CATALOG_SETTING_KEYS.VARIANT_CODE_SEPARATOR]: '-',
			[CATALOG_SETTING_KEYS.INHERITED_FIELDS]: [],
			[CATALOG_SETTING_KEYS.DUPLICATE_THRESHOLD]: 0.85,
			[CATALOG_SETTING_KEYS.REQUIRED_FIELDS]: [],
			[CATALOG_SETTING_KEYS.STOCK_QUANTITY_ON_SELLING_LINES]: false,
			[CATALOG_SETTING_KEYS.STOCK_QUANTITY_ON_BUYING_LINES]: false,
			[CATALOG_SETTING_KEYS.STOCK_QUANTITY_ON_STOCK_LINES]: false,
			[CATALOG_SETTING_KEYS.DEFAULT_KINDS]: [ItemKind.SOLD, ItemKind.PURCHASED],
			[CATALOG_SETTING_KEYS.DEFAULT_STOCK_LOCATION]: undefined,
			[CATALOG_SETTING_KEYS.DEFAULT_SALES_UNIT]: undefined,
			[CATALOG_SETTING_KEYS.DEFAULT_PURCHASE_UNIT]: undefined,
			[CATALOG_SETTING_KEYS.DEFAULT_TAX_CATEGORY]: undefined,
			[CATALOG_SETTING_KEYS.DEFAULT_MIN_ORDER_QUANTITY]: undefined,
			[CATALOG_SETTING_KEYS.DEFAULT_ORDER_MULTIPLE]: undefined,
			[CATALOG_SETTING_KEYS.DEFAULT_LEAD_TIME]: undefined,
			[CATALOG_SETTING_KEYS.UNIQUE_CODES]: false,
			[CATALOG_SETTING_KEYS.PROTECT_REFERENCED_ITEMS]: false,
			[CATALOG_SETTING_KEYS.LOCK_MOVED_ITEMS]: false,
			[CATALOG_SETTING_KEYS.TEMPLATES_OFF_DOCUMENTS]: false,
			[CATALOG_SETTING_KEYS.LOCK_TRADED_CODES]: false,
			[CATALOG_SETTING_KEYS.NAME_FROM_CODE]: false,
			[CATALOG_SETTING_KEYS.CLEAN_DESCRIPTIONS]: false
		});
	});

	it('gives every item default but the supplier a declared organization setting', () => {
		const declared = new Set(KEYS as string[]);
		const fieldsWithOrganizationValue = Object.values(ItemDefaultField).filter(
			(field) => field !== ItemDefaultField.SUPPLIER
		);

		expect(Object.keys(CATALOG_ORGANIZATION_DEFAULT_SETTING).sort()).toEqual(fieldsWithOrganizationValue.sort());
		for (const key of Object.values(CATALOG_ORGANIZATION_DEFAULT_SETTING)) {
			expect(declared.has(key)).toBe(true);
		}
	});
});
