/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's registries, built from a
 * configured plugin list that holds this plugin only.
 */
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./accounting.plugin').AccountingPlugin] })
}));

import 'reflect-metadata';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { ModuleMetadata } from '@nestjs/common';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { getMetadataArgsStorage } from 'typeorm';
import { FeatureEnum } from '@gauzy/contracts';
import {
	getEntitiesFromPlugins,
	getFeaturesFromPlugins,
	getMigrationsFromPlugins,
	getSettingsFromPlugins,
	getSubscribersFromPlugins
} from '@gauzy/plugin';
import { ACCOUNTING_ENTITIES } from './accounting-entities';
import { ACCOUNTING_REPOSITORIES } from './accounting-repositories';
import { AccountingSchedulePlugin } from './accounting-schedule.plugin';
import { AccountingFeatures } from './accounting.features';
import { AccountingModule } from './accounting.module';
import { AccountingPlugin } from './accounting.plugin';
import { ACCOUNTING_SETTING_CONTRIBUTIONS } from './accounting.settings';
import { ACCOUNTING_MIGRATIONS, ACCOUNTING_TABLES } from './database/accounting-migrations';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');
type SkipExport = typeof import('@gauzy/core/src/lib/export-import/skip-export.decorator');

const { PluginFeatureRegistry, PluginSettingRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);
const { isExportSkipped } = jest.requireActual<SkipExport>('@gauzy/core/src/lib/export-import/skip-export.decorator');

/** A kernel registry, filled from the configured plugin list as at boot. */
function bootRegistry<T extends { onModuleInit(): void }>(Registry: new () => T): T {
	const registry = new Registry();
	registry.onModuleInit();
	return registry;
}

/** The table each entity the plugin contributes is stored in, in the order it contributes them. */
function contributedTables(): Array<string | undefined> {
	const { tables } = getMetadataArgsStorage();
	return getEntitiesFromPlugins([AccountingPlugin]).map(
		(entity) => tables.find(({ target }) => target === entity)?.name
	);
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

	it('creates its tables through its own migrations, and has an entity for each', () => {
		expect(getMigrationsFromPlugins([AccountingPlugin])).toEqual(ACCOUNTING_MIGRATIONS);
		expect([...contributedTables()].sort()).toEqual(ACCOUNTING_TABLES.map(({ name }) => name).sort());
	});

	it('lists every entity for the tenant export and import, each after the ones it names', () => {
		const order = contributedTables();
		const early = ACCOUNTING_TABLES.flatMap((table) =>
			(table.foreignKeys ?? [])
				.filter(({ references }) => order.indexOf(references) > order.indexOf(table.name))
				.map(({ name }) => name)
		);

		expect(getEntitiesFromPlugins([AccountingPlugin]).filter((entity) => isExportSkipped(entity))).toEqual([]);
		expect(early).toEqual([]);
	});

	it('provides both repositories of each entity', () => {
		const expected = getEntitiesFromPlugins([AccountingPlugin]).flatMap(({ name }) => [
			`TypeOrm${name}Repository`,
			`MikroOrm${name}Repository`
		]);

		expect(ACCOUNTING_REPOSITORIES.map(({ name }) => name)).toEqual(expected);
	});

	it('changes nothing for a tenant on its own: no route, subscriber or global module yet', () => {
		const metadataOf = (key: string) => Reflect.getMetadata(key, AccountingModule) ?? [];

		expect(getSubscribersFromPlugins([AccountingPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, AccountingModule)).toBeUndefined();
		expect(metadataOf(MODULE_METADATA.CONTROLLERS)).toEqual([]);
		expect(metadataOf(MODULE_METADATA.EXPORTS)).toEqual([]);
	});
});

/** The two connections the application opens before its plugins start, here on empty databases in memory. */
function connections(): NonNullable<ModuleMetadata['imports']> {
	return [
		TypeOrmModule.forRoot({ type: 'better-sqlite3', database: ':memory:', entities: ACCOUNTING_ENTITIES }),
		MikroOrmModule.forRoot({ driver: BetterSqliteDriver, dbName: ':memory:', entities: ACCOUNTING_ENTITIES })
	];
}

describe('the plugin classes as Nest modules', () => {
	it('starts in the API, with every repository on the connection of its ORM', async () => {
		const application = await Test.createTestingModule({ imports: [...connections(), AccountingPlugin] }).compile();

		await expect(application.init()).resolves.toBeDefined();
		expect(application.get(AccountingPlugin)).toBeInstanceOf(AccountingPlugin);
		for (const repository of ACCOUNTING_REPOSITORIES) {
			expect(application.get(repository, { strict: false })).toBeInstanceOf(repository);
		}

		await application.close();
	});

	it('starts in the worker, without a database connection', async () => {
		const application = await Test.createTestingModule({ imports: [AccountingSchedulePlugin] }).compile();

		await expect(application.init()).resolves.toBeDefined();
		expect(application.get(AccountingSchedulePlugin)).toBeInstanceOf(AccountingSchedulePlugin);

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
