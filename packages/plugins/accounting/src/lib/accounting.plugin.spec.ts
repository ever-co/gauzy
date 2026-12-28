/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's registries, built from a
 * configured plugin list that holds this plugin only.
 */
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./accounting.plugin').AccountingPlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { FeatureEnum } from '@gauzy/contracts';
import {
	getEntitiesFromPlugins,
	getFeaturesFromPlugins,
	getMigrationsFromPlugins,
	getSettingsFromPlugins,
	getSubscribersFromPlugins
} from '@gauzy/plugin';
import { AccountingSchedulePlugin } from './accounting-schedule.plugin';
import { AccountingFeatures } from './accounting.features';
import { AccountingModule } from './accounting.module';
import { AccountingPlugin } from './accounting.plugin';
import { ACCOUNTING_SETTING_CONTRIBUTIONS } from './accounting.settings';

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

describe('AccountingPlugin', () => {
	it('adds FEATURE_ACCOUNTING to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect(features.codes).toEqual(['FEATURE_ACCOUNTING']);
		expect(features.find('FEATURE_ACCOUNTING')?.defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(AccountingFeatures.ACCOUNTING).toBe('FEATURE_ACCOUNTING');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_ACCOUNTING');
	});

	it('declares the settings with the defaults that keep the organization record as it is', () => {
		const settings = bootRegistry(PluginSettingRegistry);
		const declared = Object.fromEntries(
			ACCOUNTING_SETTING_CONTRIBUTIONS.map(({ key }) => {
				const setting = settings.find(key);
				return [key, [setting?.type, setting?.default, setting?.scope]];
			})
		);

		expect(declared).toEqual({
			'accounting.allowUnreviewedTemplates': ['boolean', false, 'TENANT'],
			'accounting.maxActiveDimensions': ['number', 12, 'ORGANIZATION'],
			'accounting.maxLedgerBooks': ['number', 6, 'ORGANIZATION'],
			'accounting.maxLineShares': ['number', 20, 'ORGANIZATION'],
			'accounting.chart.codeRequired': ['boolean', false, 'ORGANIZATION'],
			'accounting.chart.codeMask': ['string', undefined, 'ORGANIZATION'],
			'accounting.chart.allowLocalAccounts': ['boolean', true, 'ORGANIZATION'],
			'accounting.chart.allowDetach': ['boolean', true, 'ORGANIZATION'],
			'accounting.fiscalYear.autoNextYearDays': ['number', 30, 'ORGANIZATION'],
			'accounting.lockOrganizationCurrency': ['boolean', false, 'ORGANIZATION'],
			'accounting.syncOrganizationFiscalDates': ['boolean', false, 'ORGANIZATION']
		});
		for (const { description } of ACCOUNTING_SETTING_CONTRIBUTIONS) {
			expect(description).toBeTruthy();
		}
	});

	it('brings no table, subscriber, migration, route, provider or global module yet', () => {
		const metadataOf = (key: string) => Reflect.getMetadata(key, AccountingModule) ?? [];

		expect(getEntitiesFromPlugins([AccountingPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([AccountingPlugin])).toEqual([]);
		expect(getMigrationsFromPlugins([AccountingPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, AccountingModule)).toBeUndefined();
		expect(metadataOf(MODULE_METADATA.CONTROLLERS)).toEqual([]);
		expect(metadataOf(MODULE_METADATA.PROVIDERS)).toEqual([]);
		expect(metadataOf(MODULE_METADATA.EXPORTS)).toEqual([]);
	});
});

describe('the plugin classes as Nest modules', () => {
	it.each([
		['the API', AccountingPlugin],
		['the worker', AccountingSchedulePlugin]
	])('starts in %s', async (_host, plugin) => {
		const application = await Test.createTestingModule({ imports: [plugin] }).compile();

		await expect(application.init()).resolves.toBeDefined();
		expect(application.get(plugin)).toBeInstanceOf(plugin);

		await application.close();
	});
});

describe('AccountingSchedulePlugin', () => {
	it('is a plugin the worker can host, with no schedule and no contribution yet', () => {
		const plugins = [AccountingSchedulePlugin];

		expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AccountingSchedulePlugin)).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AccountingSchedulePlugin) ?? []).toEqual([]);
		expect(getEntitiesFromPlugins(plugins)).toEqual([]);
		expect(getMigrationsFromPlugins(plugins)).toEqual([]);
		expect(getFeaturesFromPlugins(plugins)).toEqual([]);
		expect(getSettingsFromPlugins(plugins)).toEqual([]);
	});
});
