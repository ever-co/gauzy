/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's feature registry, built from
 * a configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./fixed-assets.plugin').FixedAssetsPlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { COMMERCE_CATALOGUE } from '@gauzy/core/src/lib/feature/commerce-feature-catalogue';
import { getEntitiesFromPlugins, getMigrationsFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { FIXED_ASSETS_FEATURE_ROW, FixedAssetsFeatures } from './fixed-assets.features';
import { FixedAssetsModule } from './fixed-assets.module';
import { FixedAssetsPlugin } from './fixed-assets.plugin';
import { FixedAssetsPorts } from './ports/fixed-assets-ports.service';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');

const { PluginFeatureRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);

describe('FixedAssetsPlugin', () => {
	it('adds FEATURE_FIXED_ASSETS to the feature catalogue, off for every tenant and without needing accounting', () => {
		const features = new PluginFeatureRegistry();
		features.onModuleInit();

		expect([...features.codes]).toEqual(['FEATURE_FIXED_ASSETS']);
		expect(features.find('FEATURE_FIXED_ASSETS').defaultEnabled).toBe(false);
		expect(features.find('FEATURE_FIXED_ASSETS').dependsOn).toBeUndefined();
		expect(FixedAssetsFeatures.FIXED_ASSETS).toBe('FEATURE_FIXED_ASSETS');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_FIXED_ASSETS');
	});

	it('ships the row a fresh installation gets from the platform catalogue', () => {
		const platformRow = COMMERCE_CATALOGUE.find(({ code }) => code === 'FEATURE_FIXED_ASSETS');

		expect(platformRow).toEqual({ ...FIXED_ASSETS_FEATURE_ROW, defaultEnabled: false });
	});

	it('changes nothing for a tenant on its own: no table, subscriber, route or global module', () => {
		expect(getEntitiesFromPlugins([FixedAssetsPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([FixedAssetsPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, FixedAssetsModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, FixedAssetsModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, FixedAssetsModule)).toEqual([FixedAssetsPorts]);
	});

	it('hands the platform the seed of its feature row', () => {
		expect(getMigrationsFromPlugins([FixedAssetsPlugin]).map(({ name }) => name)).toEqual([
			'SeedFixedAssetsFeature1791000080190'
		]);
	});
});
