/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's registries, built from a
 * configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./integration-hub.plugin').IntegrationHubPlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { IntegrationHubFeatures } from './integration-hub.features';
import { IntegrationHubModule } from './integration-hub.module';
import { IntegrationHubPlugin } from './integration-hub.plugin';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');
type IntegrationRegistries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-integration.registry');

const { PluginFeatureRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);
const { PluginIntegrationRegistry } = jest.requireActual<IntegrationRegistries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-integration.registry'
);

/** A kernel registry, filled from the configured plugin list as at boot. */
function bootRegistry<T extends { onModuleInit(): void }>(Registry: new () => T): T {
	const registry = new Registry();
	registry.onModuleInit();
	return registry;
}

describe('IntegrationHubPlugin', () => {
	it('adds FEATURE_INTEGRATION_HUB to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect(features.codes).toEqual(['FEATURE_INTEGRATION_HUB']);
		expect(features.find('FEATURE_INTEGRATION_HUB').defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(IntegrationHubFeatures.INTEGRATION_HUB).toBe('FEATURE_INTEGRATION_HUB');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_INTEGRATION_HUB');
	});

	it('changes nothing for a tenant on its own: no table, subscriber, provider, connector or global module', () => {
		const declarations = bootRegistry(PluginIntegrationRegistry);

		expect(getEntitiesFromPlugins([IntegrationHubPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([IntegrationHubPlugin])).toEqual([]);
		expect(declarations.report()).toEqual({ accepted: [], refused: [] });
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, IntegrationHubModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, IntegrationHubModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, IntegrationHubModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, IntegrationHubModule) ?? []).toEqual([]);
	});
});
