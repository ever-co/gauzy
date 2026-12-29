/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's feature and setting
 * registries, built from a configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./payroll.plugin').PayrollPlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getMigrationsFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { PayrollFeatures } from './payroll.features';
import { PayrollModule } from './payroll.module';
import { PayrollPlugin } from './payroll.plugin';
import { PayrollSettingKeys } from './payroll.settings';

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

describe('PayrollPlugin', () => {
	it('adds FEATURE_PAYROLL to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect(features.codes).toEqual(['FEATURE_PAYROLL']);
		expect(features.find('FEATURE_PAYROLL').defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(PayrollFeatures.PAYROLL).toBe('FEATURE_PAYROLL');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_PAYROLL');
	});

	it('declares its eight settings per organization, each with the default that keeps what happens today', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect([...settings.keys].sort()).toEqual(Object.values(PayrollSettingKeys).sort());
		for (const key of Object.values(PayrollSettingKeys)) {
			expect({ key, scope: settings.find(key).scope }).toEqual({ key, scope: 'ORGANIZATION' });
		}
		const defaults = Object.fromEntries([...settings.keys].map((key) => [key, settings.decode(key, undefined)]));
		expect(defaults).toEqual({
			'payroll.ownPayVisible': false,
			'payroll.unprovenExemptionsAtYearEnd': true,
			'payroll.documentReading': false,
			'payroll.assistantEnabled': false,
			'payroll.contractorEmploymentTypeIds': [],
			'payroll.hoursOverrunWarnPercent': 25,
			'payroll.statisticsFromPayslips': false,
			'payroll.accounts': {}
		});
	});

	it('reads back a stored setting in the type it declares', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect(settings.decode(PayrollSettingKeys.OWN_PAY_VISIBLE, 'true')).toBe(true);
		expect(settings.decode(PayrollSettingKeys.HOURS_OVERRUN_WARN_PERCENT, '10')).toBe(10);
		expect(settings.decode(PayrollSettingKeys.CONTRACTOR_EMPLOYMENT_TYPE_IDS, 'freelance, agency')).toEqual([
			'freelance',
			'agency'
		]);
		expect(settings.decode(PayrollSettingKeys.ACCOUNTS, '{"payable":"2300"}')).toEqual({ payable: '2300' });
	});

	it('changes nothing for a tenant on its own: no table, subscriber, provider or global module', () => {
		expect(getEntitiesFromPlugins([PayrollPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([PayrollPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, PayrollModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PayrollModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, PayrollModule) ?? []).toEqual([]);
	});

	it('hands the platform the seed of its feature row and the grant step of its default permissions', () => {
		const migrations = getMigrationsFromPlugins([PayrollPlugin]);

		expect(migrations.map((migration) => migration.name)).toEqual([
			'SeedPayrollFeature1791000098190',
			'SeedPayrollRolePermissions1791000098195'
		]);
	});
});
