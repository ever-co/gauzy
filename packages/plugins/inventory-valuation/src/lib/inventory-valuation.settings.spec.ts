// The core barrel boots the whole application graph; the plugin takes decorators, base classes and helpers from it.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').coreStandIn());

import 'reflect-metadata';
import { getSettingsFromPlugins } from '@gauzy/plugin';
import { InventoryValuationPlugin } from './inventory-valuation.plugin';
import {
	INVENTORY_VALUATION_SETTING_DEFAULTS,
	INVENTORY_VALUATION_SETTINGS,
	InventoryValuationSetting
} from './inventory-valuation.settings';

/** The JavaScript type of a default, as the setting type names it; an optional setting has none. */
const DEFAULT_TYPES: Record<string, string> = {
	string: 'string',
	number: 'number',
	boolean: 'boolean',
	json: 'object'
};

describe('the stock valuation settings', () => {
	it('are contributed through the plugin, for an organization, each with a type its default has', () => {
		expect(getSettingsFromPlugins([InventoryValuationPlugin])).toEqual(INVENTORY_VALUATION_SETTINGS);
		for (const { key, type, scope, description, default: value } of INVENTORY_VALUATION_SETTINGS) {
			expect({ key, scope }).toEqual({ key, scope: 'ORGANIZATION' });
			expect(description).toMatch(/\S/);
			if (value !== null) {
				expect({ key, type: typeof value }).toEqual({ key, type: DEFAULT_TYPES[type] });
			}
		}
	});

	it('cover each key once, named after the member of the settings it fills', () => {
		const keys = INVENTORY_VALUATION_SETTINGS.map((setting) => setting.key);

		expect(keys).toEqual(Object.values(InventoryValuationSetting));
		expect(new Set(keys).size).toBe(keys.length);
		expect(keys).toEqual(
			Object.keys(INVENTORY_VALUATION_SETTING_DEFAULTS).map((member) => `inventory-valuation.${member}`)
		);
		expect(
			Object.fromEntries(INVENTORY_VALUATION_SETTINGS.map((setting) => [setting.key, setting.default]))
		).toEqual(
			Object.fromEntries(
				Object.entries(INVENTORY_VALUATION_SETTING_DEFAULTS).map(([member, value]) => [
					`inventory-valuation.${member}`,
					value
				])
			)
		);
	});

	it('keep what inventory does without valuation while an organization has saved nothing', () => {
		expect(INVENTORY_VALUATION_SETTING_DEFAULTS).toEqual({
			defaultMethod: 'FIFO',
			allowLastInFirstOut: false,
			keyScope: 'LOCATION',
			allowNegativeStock: false,
			refuseBackdatedNegative: false,
			perpetualInventory: false,
			itemWiseAccounts: false,
			costFromBillPrice: false,
			freezeUntil: null,
			freezeAfterDays: 0,
			recalculationQuietWindow: null,
			integrityTolerance: '0',
			closingAgreement: 'WARN'
		});
	});
});
