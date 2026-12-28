/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's registries, built from a
 * configured plugin list that holds this plugin only.
 */
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./manufacturing.plugin').ManufacturingPlugin] })
}));

import 'reflect-metadata';
import { getMetadataArgsStorage } from 'typeorm';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import {
	getEntitiesFromPlugins,
	getMigrationsFromPlugins,
	getSettingsFromPlugins,
	getSubscribersFromPlugins,
	PLUGIN_METADATA
} from '@gauzy/plugin';
import { MANUFACTURING_MIGRATIONS, MANUFACTURING_TABLES } from './database/manufacturing-migrations';
import { MANUFACTURING_REPOSITORIES } from './manufacturing-repositories';
import { MANUFACTURING_FEATURE_ROW, ManufacturingFeatures } from './manufacturing.features';
import { ManufacturingModule } from './manufacturing.module';
import { ManufacturingPlugin } from './manufacturing.plugin';
import { ManufacturingSetting as KEYS } from './manufacturing.settings';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');
type SkipExport = typeof import('@gauzy/core/src/lib/export-import/skip-export.decorator');
type ExportRedact = typeof import('@gauzy/core/src/lib/export-import/export-redact.decorator');

const { PluginFeatureRegistry, PluginSettingRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);
const { isExportSkipped } = jest.requireActual<SkipExport>('@gauzy/core/src/lib/export-import/skip-export.decorator');
const { getExportRedactedProperties } = jest.requireActual<ExportRedact>(
	'@gauzy/core/src/lib/export-import/export-redact.decorator'
);

/** A kernel registry, filled from the configured plugin list as at boot. */
function bootRegistry<T extends { onModuleInit(): void }>(Registry: new () => T): T {
	const registry = new Registry();
	registry.onModuleInit();
	return registry;
}

/** The table each entity the plugin contributes is stored in, in the order it contributes them. */
function contributedTables(): (string | undefined)[] {
	const { tables } = getMetadataArgsStorage();
	return getEntitiesFromPlugins([ManufacturingPlugin]).map(
		(entity) => tables.find((table) => table.target === entity)?.name
	);
}

describe('ManufacturingPlugin', () => {
	beforeAll(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterAll(() => {
		jest.restoreAllMocks();
	});

	it('adds its feature to the feature catalogue, off for every tenant and only with the catalog', () => {
		const features = bootRegistry(PluginFeatureRegistry);
		const builtIn: string[] = Object.values(FeatureEnum);

		expect(features.codes).toEqual(['FEATURE_MANUFACTURING']);
		expect(features.find('FEATURE_MANUFACTURING')).toEqual(
			expect.objectContaining({ defaultEnabled: false, dependsOn: ['FEATURE_CATALOG'] })
		);
		expect(features.findUnsatisfiedDependencies([...builtIn, 'FEATURE_CATALOG'])).toEqual([]);
		expect(builtIn).not.toContain(MANUFACTURING_FEATURE_ROW.code);
		expect(Object.values(ManufacturingFeatures)).toEqual(['FEATURE_MANUFACTURING']);
	});

	it('loads after the catalog plugin, whose items its structures are made of', () => {
		expect(Reflect.getMetadata(PLUGIN_METADATA.DEPENDS_ON, ManufacturingPlugin)).toEqual(['@gauzy/plugin-catalog']);
	});

	it('runs its migrations, and has an entity for every table they create', () => {
		const migrated = MANUFACTURING_TABLES.map((table) => table.name);

		expect(getMigrationsFromPlugins([ManufacturingPlugin])).toEqual(MANUFACTURING_MIGRATIONS);
		expect([...contributedTables()].sort()).toEqual([...migrated].sort());
	});

	it('puts every table in the tenant export but the explosion, and no digest that says the explosion is written', () => {
		// An import maps foreign keys only: the path and the source of an exploded row would name the exported lines.
		const entities = getEntitiesFromPlugins([ManufacturingPlugin]);
		const skipped = entities.filter((entity) => isExportSkipped(entity)).map(({ name }) => name);
		const redacted = entities.flatMap((entity) =>
			[...getExportRedactedProperties(entity)].map(([column, { blank }]) => ({
				column: `${entity.name}.${column}`,
				blank
			}))
		);

		expect(skipped).toEqual(['BillOfMaterialsExplosion']);
		expect(redacted).toEqual([{ column: 'BillOfMaterials.explosionHash', blank: true }]);
	});

	it('lists a table after the ones it names, so that an import finds the rows they were given', () => {
		const order = contributedTables();
		const early = MANUFACTURING_TABLES.flatMap((table) =>
			(table.foreignKeys ?? [])
				.filter(({ references }) => order.indexOf(references) > order.indexOf(table.name))
				.map(({ name }) => name)
		);

		expect(early).toEqual([]);
	});

	it('provides both repositories of each entity', () => {
		const names = MANUFACTURING_REPOSITORIES.map((repository) => repository.name);
		const expected = getEntitiesFromPlugins([ManufacturingPlugin]).flatMap((entity) => [
			`TypeOrm${entity.name}Repository`,
			`MikroOrm${entity.name}Repository`
		]);

		expect(names).toEqual(expected);
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, ManufacturingModule)).toEqual(MANUFACTURING_REPOSITORIES);
	});

	it('changes nothing for a tenant on its own: no route, subscriber or global module', () => {
		expect(getSubscribersFromPlugins([ManufacturingPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, ManufacturingModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, ManufacturingModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, ManufacturingModule) ?? []).toEqual([]);
	});

	describe('settings', () => {
		it('are declared for every key, each described and set per organization', () => {
			const declared = getSettingsFromPlugins([ManufacturingPlugin]);

			expect(declared.map((setting) => setting.key)).toEqual(Object.values(KEYS));
			for (const setting of declared) {
				expect({ key: setting.key, scope: setting.scope }).toEqual({ key: setting.key, scope: 'ORGANIZATION' });
				expect(setting.description?.length).toBeGreaterThan(0);
			}
		});

		it.each([
			[KEYS.DEFAULT_RATE_BASIS, 'VALUATION'],
			[KEYS.DEFAULT_MATERIAL_SOURCE, 'ISSUED_TO_ORDER'],
			[KEYS.DEFAULT_ISSUE_MODE, 'WORK_ORDER'],
			[KEYS.DEFAULT_CONSUMPTION_BASIS, 'STRUCTURE'],
			[KEYS.CHANGE_CONTROL, false],
			[KEYS.DAILY_COST_REFRESH, false],
			[KEYS.STRUCTURE_NUMBERING_SERIES, null],
			[KEYS.DESIGN_NUMBERING_SERIES, null]
		])('%s reads as %p until an organization sets it', (key, value) => {
			expect(bootRegistry(PluginSettingRegistry).decode(key, undefined)).toBe(value);
		});

		it('read back what an organization saved', () => {
			const settings = bootRegistry(PluginSettingRegistry);

			expect(settings.decode(KEYS.DEFAULT_RATE_BASIS, 'PRICE_LIST')).toBe('PRICE_LIST');
			expect(settings.decode(KEYS.CHANGE_CONTROL, 'true')).toBe(true);
			expect(settings.decode(KEYS.STRUCTURE_NUMBERING_SERIES, 'series-1')).toBe('series-1');
		});
	});
});
