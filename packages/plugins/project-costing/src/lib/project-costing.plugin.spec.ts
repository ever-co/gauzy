/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's registries, built from a
 * configured plugin list that holds this plugin only.
 */
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./project-costing.plugin').ProjectCostingPlugin] })
}));

import 'reflect-metadata';
import { getMetadataArgsStorage } from 'typeorm';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum, PROJECT_COSTING_SETTING_KEYS } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { PROJECT_COSTING_TABLES } from './database/project-costing-migrations';
import { PROJECT_COSTING_REPOSITORIES } from './project-costing-repositories';
import { PROJECT_COSTING_FEATURE_ROW, ProjectCostingFeatures } from './project-costing.features';
import { ProjectCostingModule } from './project-costing.module';
import { ProjectCostingPlugin } from './project-costing.plugin';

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
function contributedTables(): (string | undefined)[] {
	const { tables } = getMetadataArgsStorage();
	return getEntitiesFromPlugins([ProjectCostingPlugin]).map(
		(entity) => tables.find((table) => table.target === entity)?.name
	);
}

describe('ProjectCostingPlugin', () => {
	beforeAll(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterAll(() => {
		jest.restoreAllMocks();
	});

	it('adds its feature to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);
		const builtIn: string[] = Object.values(FeatureEnum);

		expect(features.codes).toEqual(['FEATURE_PROJECT_COSTING']);
		expect(features.find('FEATURE_PROJECT_COSTING').defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(builtIn)).toEqual([]);
		expect(builtIn).not.toContain(PROJECT_COSTING_FEATURE_ROW.code);
		expect(Object.values(ProjectCostingFeatures)).toEqual(['FEATURE_PROJECT_COSTING']);
	});

	it('has an entity for every table it creates, and lists each for the tenant export and import', () => {
		const migrated = PROJECT_COSTING_TABLES.map((table) => table.name);

		expect([...contributedTables()].sort()).toEqual([...migrated].sort());
		expect(getEntitiesFromPlugins([ProjectCostingPlugin]).filter((entity) => isExportSkipped(entity))).toEqual([]);
	});

	it('lists a table after the ones it names, so that an import finds the rows they were given', () => {
		const order = contributedTables();
		const early = PROJECT_COSTING_TABLES.flatMap((table) =>
			(table.foreignKeys ?? [])
				.filter(({ references }) => order.includes(references))
				.filter(({ references }) => order.indexOf(references) > order.indexOf(table.name))
				.map(({ name }) => name)
		);

		expect(early).toEqual([]);
	});

	it('provides both repositories of each entity', () => {
		const names = PROJECT_COSTING_REPOSITORIES.map((repository) => repository.name);
		const expected = getEntitiesFromPlugins([ProjectCostingPlugin]).flatMap((entity) => [
			`TypeOrm${entity.name}Repository`,
			`MikroOrm${entity.name}Repository`
		]);

		expect(names).toEqual(expected);
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, ProjectCostingModule)).toEqual(
			PROJECT_COSTING_REPOSITORIES
		);
	});

	it('changes nothing for a tenant on its own: no route, subscriber or global module', () => {
		expect(getSubscribersFromPlugins([ProjectCostingPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, ProjectCostingModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, ProjectCostingModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, ProjectCostingModule) ?? []).toEqual([]);
	});

	describe('settings', () => {
		const KEYS = PROJECT_COSTING_SETTING_KEYS;

		it('are declared for every key of the contract, for each organization', () => {
			const settings = bootRegistry(PluginSettingRegistry);

			for (const key of Object.values(KEYS)) {
				expect({ key, scope: settings.find(key)?.scope }).toEqual({ key, scope: 'ORGANIZATION' });
				expect(settings.find(key)?.description?.length).toBeGreaterThan(0);
			}
		});

		it.each([
			[KEYS.BILL_RATE_MODE, 'EXISTING_FIRST'],
			[KEYS.LOCK_APPROVED_TIME, false],
			[KEYS.REFUSE_SELF_APPROVAL, false],
			[KEYS.DEPENDENCY_ENFORCEMENT, 'WARN'],
			[KEYS.CLOSED_TASK_TIME, 'ALLOW'],
			[KEYS.RESCHEDULING, 'PROPOSED'],
			[KEYS.EVIDENCE_ACTIVITY_LEVEL, false],
			[KEYS.EVIDENCE_SCREENSHOTS, false],
			[KEYS.BUDGET_SOURCE, 'PROJECT']
		])('%s leaves what an organization does today as it is until it is set', (key, value) => {
			expect(bootRegistry(PluginSettingRegistry).decode(key, undefined)).toBe(value);
		});

		it('look a cost up from the most specific rate on, and tell managers at 80 and 100 percent', () => {
			const settings = bootRegistry(PluginSettingRegistry);

			expect(settings.decode(KEYS.COST_RATE_ORDER, undefined)).toEqual([
				'EMPLOYEE_ACTIVITY_CARD',
				'EMPLOYEE_CARD',
				'LEVEL_ACTIVITY_CARD',
				'ACTIVITY_DEFAULT',
				'PAYROLL',
				'LOG_PAY_RATE'
			]);
			expect(settings.decode(KEYS.COST_RATE_ORDER, '["PAYROLL"]')).toEqual(['PAYROLL']);
			expect(settings.decode(KEYS.BUDGET_THRESHOLDS, undefined)).toEqual([80, 100]);
			expect(settings.decode(KEYS.BUDGET_THRESHOLDS, '[50, 90]')).toEqual([50, 90]);
		});
	});
});
