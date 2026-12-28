/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's registries, built from a
 * configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./custom-fields.plugin').CustomFieldsPlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { CUSTOM_FIELDS_FEATURE_ROWS, CustomFieldsFeatures } from './custom-fields.features';
import { CustomFieldsModule } from './custom-fields.module';
import { CustomFieldsPlugin } from './custom-fields.plugin';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');
type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { PluginFeatureRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);
const { COMMERCE_CATALOGUE } = jest.requireActual<Catalogue>('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODES = ['FEATURE_CUSTOM_FIELDS', 'FEATURE_CUSTOM_RECORD_TYPES'];

/** The kernel's feature registry, filled from the configured plugin list as at boot. */
function bootFeatureRegistry() {
	const registry = new PluginFeatureRegistry();
	registry.onModuleInit();
	return registry;
}

describe('CustomFieldsPlugin', () => {
	beforeAll(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterAll(() => {
		jest.restoreAllMocks();
	});

	it('adds both features to the feature catalogue, each off for every tenant', () => {
		const features = bootFeatureRegistry();

		expect(features.codes).toEqual(CODES);
		expect(CODES.map((code) => features.find(code)?.defaultEnabled)).toEqual([false, false]);
		expect(Object.values(CustomFieldsFeatures)).toEqual(CODES);
	});

	it('makes custom record types depend on custom fields, which the platform does not have itself', () => {
		const features = bootFeatureRegistry();
		const builtIn: string[] = Object.values(FeatureEnum);

		expect(features.find('FEATURE_CUSTOM_FIELDS')?.dependsOn).toEqual([]);
		expect(features.find('FEATURE_CUSTOM_RECORD_TYPES')?.dependsOn).toEqual(['FEATURE_CUSTOM_FIELDS']);
		expect(features.findUnsatisfiedDependencies(builtIn)).toEqual([]);
		expect(CODES.filter((code) => builtIn.includes(code))).toEqual([]);
	});

	it('writes the rows a fresh installation gets from the platform catalogue', () => {
		const catalogueRows = CODES.map((code) => COMMERCE_CATALOGUE.find((feature) => feature.code === code));

		expect(catalogueRows).toEqual(CUSTOM_FIELDS_FEATURE_ROWS.map((row) => ({ ...row, defaultEnabled: false })));
	});

	it('changes nothing for a tenant on its own: no table, subscriber, provider, route or global module', () => {
		expect(getEntitiesFromPlugins([CustomFieldsPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([CustomFieldsPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, CustomFieldsModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, CustomFieldsModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, CustomFieldsModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, CustomFieldsModule) ?? []).toEqual([]);
	});
});
