// The core barrel boots the whole application graph; the plugin's seed migration calls only the migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import {
	getEntitiesFromPlugins,
	getFeaturesFromPlugins,
	getMigrationsFromPlugins,
	getPermissionsFromPlugins,
	getPluginDependencies,
	getSettingsFromPlugins,
	getSubscribersFromPlugins,
	resolvePluginLoadOrder
} from '@gauzy/plugin';
import { SeedInventoryValuationFeature1791000086190 } from './database/migrations/1791000086190-SeedInventoryValuationFeature';
import { InventoryValuationFeature } from './inventory-valuation.features';
import { InventoryValuationModule } from './inventory-valuation.module';
import { InventoryValuationPlugin } from './inventory-valuation.plugin';

/** A stand-in for the inventory plugin: the load-order resolver knows it by its class name. */
class InventoryPlugin {}

describe('InventoryValuationPlugin', () => {
	it('contributes FEATURE_INVENTORY_VALUATION, off for every tenant and requiring FEATURE_INVENTORY', () => {
		expect(getFeaturesFromPlugins([InventoryValuationPlugin])).toEqual([
			expect.objectContaining({
				code: 'FEATURE_INVENTORY_VALUATION',
				name: 'Stock valuation',
				defaultEnabled: false,
				dependsOn: ['FEATURE_INVENTORY']
			})
		]);
		expect(InventoryValuationFeature.FEATURE_INVENTORY_VALUATION).toBe('FEATURE_INVENTORY_VALUATION');
	});

	it('grants nothing and declares no setting, so no role and no organization setting changes', () => {
		expect(getPermissionsFromPlugins([InventoryValuationPlugin])).toEqual([]);
		expect(getSettingsFromPlugins([InventoryValuationPlugin])).toEqual([]);
	});

	it('runs only the seed of its feature row: no table is created, so no inventory table changes', () => {
		expect(getMigrationsFromPlugins([InventoryValuationPlugin])).toEqual([
			SeedInventoryValuationFeature1791000086190
		]);
	});

	it('names the inventory plugin as its prerequisite, by package, without importing it', () => {
		expect(getPluginDependencies(InventoryValuationPlugin)).toEqual(['@gauzy/plugin-inventory']);
	});

	it('loads after the inventory plugin, and is refused where the inventory plugin is missing', () => {
		expect(resolvePluginLoadOrder([InventoryValuationPlugin, InventoryPlugin])).toEqual([
			InventoryPlugin,
			InventoryValuationPlugin
		]);
		expect(() => resolvePluginLoadOrder([InventoryValuationPlugin])).toThrow(/@gauzy\/plugin-inventory/);
	});

	it('changes no inventory route, job or table: no entity, no subscriber, no provider, nothing global', () => {
		expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, InventoryValuationPlugin)).toEqual([
			InventoryValuationModule
		]);
		expect(getEntitiesFromPlugins([InventoryValuationPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([InventoryValuationPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, InventoryValuationModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, InventoryValuationModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InventoryValuationModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, InventoryValuationModule) ?? []).toEqual([]);
	});
});
