/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's feature and setting
 * registries, built from a configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./organization-structure.plugin').OrganizationStructurePlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getMigrationsFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { OrganizationStructureFeatures } from './organization-structure.features';
import { OrganizationStructureModule } from './organization-structure.module';
import { OrganizationStructurePlugin } from './organization-structure.plugin';
import { OrganizationStructureSettingKeys } from './organization-structure.settings';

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

describe('OrganizationStructurePlugin', () => {
	it('adds FEATURE_ORGANIZATION_STRUCTURE to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect(features.codes).toEqual(['FEATURE_ORGANIZATION_STRUCTURE']);
		expect(features.find('FEATURE_ORGANIZATION_STRUCTURE').defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(OrganizationStructureFeatures.ORGANIZATION_STRUCTURE).toBe('FEATURE_ORGANIZATION_STRUCTURE');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_ORGANIZATION_STRUCTURE');
	});

	it('declares its two organization settings, both off until an administrator turns them on', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect([...settings.keys].sort()).toEqual([
			'organization.inAppBranding',
			'organization.lockCurrencyOnceDocuments'
		]);
		for (const key of Object.values(OrganizationStructureSettingKeys)) {
			expect({ key, scope: settings.find(key).scope }).toEqual({ key, scope: 'ORGANIZATION' });
			expect(settings.decode(key, undefined)).toBe(false);
			expect(settings.decode(key, 'true')).toBe(true);
		}
	});

	it('changes nothing for a tenant on its own: no table, subscriber, provider or global module', () => {
		expect(getEntitiesFromPlugins([OrganizationStructurePlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([OrganizationStructurePlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, OrganizationStructureModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OrganizationStructureModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, OrganizationStructureModule) ?? []).toEqual([]);
	});

	it('hands the platform the seed of its feature row and the grant step of its default permissions', () => {
		const migrations = getMigrationsFromPlugins([OrganizationStructurePlugin]);

		expect(migrations.map((migration) => migration.name)).toEqual([
			'SeedOrganizationStructureFeature1791000071190',
			'SeedOrganizationStructureRolePermissions1791000071195'
		]);
	});
});
