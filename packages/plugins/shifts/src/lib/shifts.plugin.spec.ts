/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's feature and setting
 * registries, built from a configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./shifts.plugin').ShiftsPlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { COMMERCE_CATALOGUE } from '@gauzy/core/src/lib/feature/commerce-feature-catalogue';
import { getEntitiesFromPlugins, getMigrationsFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { SHIFTS_FEATURE_ROW, ShiftsFeatures } from './shifts.features';
import { ShiftsModule } from './shifts.module';
import { ShiftsPlugin } from './shifts.plugin';
import { ShiftsSettingKeys } from './shifts.settings';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');

const { PluginFeatureRegistry, PluginSettingRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);

/** A kernel registry, filled from the configured plugin list as at boot. */
function bootRegistry<T extends { onModuleInit(): void }>(Registry: new () => T): T {
	const registry = new Registry();
	registry.onModuleInit();
	return registry;
}

describe('ShiftsPlugin', () => {
	it('adds FEATURE_SHIFTS to the feature catalogue, off for every tenant and without needing attendance', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect([...features.codes]).toEqual(['FEATURE_SHIFTS']);
		expect(features.find('FEATURE_SHIFTS').defaultEnabled).toBe(false);
		expect(features.find('FEATURE_SHIFTS').dependsOn).toBeUndefined();
		expect(ShiftsFeatures.SHIFTS).toBe('FEATURE_SHIFTS');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_SHIFTS');
	});

	it('ships the row a fresh installation gets from the platform catalogue', () => {
		const platformRow = COMMERCE_CATALOGUE.find(({ code }) => code === 'FEATURE_SHIFTS');

		expect(platformRow).toEqual({ ...SHIFTS_FEATURE_ROW, defaultEnabled: false });
	});

	it('declares the shift settings of an organization, each described', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect([...settings.keys].sort()).toEqual([
			'shifts.autoApproveCostLimit',
			'shifts.autoApproveCostLimitByLocation',
			'shifts.patternHorizonWeeks'
		]);
		for (const key of settings.keys) {
			expect({ key, scope: settings.find(key).scope }).toEqual({ key, scope: 'ORGANIZATION' });
			expect(settings.find(key).description.length).toBeGreaterThan(0);
		}
	});

	it('plans patterns eight weeks ahead and approves no trade that adds cost, until an administrator says otherwise', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect(settings.decode(ShiftsSettingKeys.patternHorizonWeeks, undefined)).toBe(8);
		expect(settings.decode(ShiftsSettingKeys.autoApproveCostLimit, undefined)).toBe('0');
		expect(settings.decode(ShiftsSettingKeys.autoApproveCostLimitByLocation, undefined)).toEqual({});
		expect(settings.decode(ShiftsSettingKeys.autoApproveCostLimit, '25.50')).toBe('25.50');
	});

	it('changes nothing for a tenant on its own: no table, subscriber, provider or global module', () => {
		expect(getEntitiesFromPlugins([ShiftsPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([ShiftsPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, ShiftsModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, ShiftsModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, ShiftsModule) ?? []).toEqual([]);
	});

	it('hands the platform the seed of its feature row', () => {
		expect(getMigrationsFromPlugins([ShiftsPlugin]).map(({ name }) => name)).toEqual([
			'SeedShiftsFeature1791000096290'
		]);
	});
});
