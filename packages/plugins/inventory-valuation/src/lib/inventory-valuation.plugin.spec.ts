// The core barrel boots the whole application graph; the plugin takes decorators, base classes and helpers from it.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').coreStandIn());

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import {
	getEntitiesFromPlugins,
	getFeaturesFromPlugins,
	getMigrationsFromPlugins,
	getPluginDependencies,
	getSubscribersFromPlugins,
	resolvePluginLoadOrder
} from '@gauzy/plugin';
import { INVENTORY_VALUATION_MIGRATIONS } from './database/migrations';
import { INVENTORY_VALUATION_ENTITIES } from './inventory-valuation.entities';
import { InventoryValuationFeature } from './inventory-valuation.features';
import { INVENTORY_VALUATION_REPOSITORIES, InventoryValuationModule } from './inventory-valuation.module';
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

	it('hands the platform its entities and the migrations that create their tables', () => {
		expect(getEntitiesFromPlugins([InventoryValuationPlugin])).toEqual(INVENTORY_VALUATION_ENTITIES);
		expect(getMigrationsFromPlugins([InventoryValuationPlugin])).toEqual(INVENTORY_VALUATION_MIGRATIONS);
	});

	it('provides the repository of each entity for both ORMs', () => {
		const provided = INVENTORY_VALUATION_REPOSITORIES.map((repository) => repository.name).sort();
		const expected = INVENTORY_VALUATION_ENTITIES.flatMap((entity) => [
			`MikroOrm${entity.name}Repository`,
			`TypeOrm${entity.name}Repository`
		]);

		expect(provided).toEqual(expected.sort());
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InventoryValuationModule)).toEqual(
			INVENTORY_VALUATION_REPOSITORIES
		);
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

	it('changes no route, job or stock event: no controller, no subscriber, nothing exported or global', () => {
		expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, InventoryValuationPlugin)).toEqual([
			InventoryValuationModule
		]);
		expect(getSubscribersFromPlugins([InventoryValuationPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, InventoryValuationModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, InventoryValuationModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, InventoryValuationModule) ?? []).toEqual([]);
	});
});
