/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's registries, built from a
 * configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./advanced-access.plugin').AdvancedAccessPlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { ADVANCED_ACCESS_FEATURE_ROWS, AdvancedAccessFeatures } from './advanced-access.features';
import { AdvancedAccessModule } from './advanced-access.module';
import { AdvancedAccessPlugin } from './advanced-access.plugin';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');

const { PluginFeatureRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);

const CODES = [
	'FEATURE_ADVANCED_ACCESS',
	'FEATURE_ACCESS_RECORD_RULES',
	'FEATURE_ACCESS_DIRECTORY',
	'FEATURE_ACCESS_PRIVACY'
];

/** A kernel registry, filled from the configured plugin list as at boot. */
function bootRegistry<T extends { onModuleInit(): void }>(Registry: new () => T): T {
	const registry = new Registry();
	registry.onModuleInit();
	return registry;
}

describe('AdvancedAccessPlugin', () => {
	beforeAll(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterAll(() => {
		jest.restoreAllMocks();
	});

	it('adds the four features to the feature catalogue, each off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect(features.codes).toEqual(CODES);
		for (const code of CODES) {
			expect(features.find(code).defaultEnabled).toBe(false);
		}
		expect(Object.values(AdvancedAccessFeatures)).toEqual(CODES);
		expect(ADVANCED_ACCESS_FEATURE_ROWS.map((row) => row.code)).toEqual(CODES);
	});

	it('makes record rules, directories and privacy depend on the main feature, which the platform does not have', () => {
		const features = bootRegistry(PluginFeatureRegistry);
		const builtIn: string[] = Object.values(FeatureEnum);

		expect(features.find('FEATURE_ADVANCED_ACCESS').dependsOn).toEqual([]);
		for (const code of CODES.slice(1)) {
			expect(features.find(code).dependsOn).toEqual(['FEATURE_ADVANCED_ACCESS']);
		}
		expect(features.findUnsatisfiedDependencies(builtIn)).toEqual([]);
		expect(CODES.filter((code) => builtIn.includes(code))).toEqual([]);
	});

	it('changes nothing for a tenant on its own: no table, subscriber, provider, route or global module', () => {
		expect(getEntitiesFromPlugins([AdvancedAccessPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([AdvancedAccessPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, AdvancedAccessModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AdvancedAccessModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, AdvancedAccessModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdvancedAccessModule) ?? []).toEqual([]);
	});
});
