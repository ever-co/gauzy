/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's feature and setting
 * registries, built from a configured plugin list that holds this plugin only, and the entity and migration lists the
 * platform hands both ORMs, the tenant export and the tenant import.
 */
// The core barrel boots the whole application graph; the plugin gets the parts it uses.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/performance-core-stand-in').serviceCore());
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./performance-reviews.plugin').PerformanceReviewsPlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, GUARDS_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FEATURE_METADATA } from '@gauzy/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { FeatureFlagGuard } from '@gauzy/core';
import { getEntitiesFromPlugins, getMigrationsFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { PerformanceReviewsFeatures } from './performance-reviews.features';
import { PerformanceReviewsModule } from './performance-reviews.module';
import { PerformanceReviewsPlugin } from './performance-reviews.plugin';
import { PerformanceReviewsSettingKeys } from './performance-reviews.settings';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');
type SkipExport = typeof import('@gauzy/core/src/lib/export-import/skip-export.decorator');

const { PluginFeatureRegistry, PluginSettingRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);
const { isExportSkipped } = jest.requireActual<SkipExport>('@gauzy/core/src/lib/export-import/skip-export.decorator');

/** What each setting answers for an organization that stored nothing. */
const DEFAULTS: Record<string, unknown> = {
	'performance.alignmentStrict': false,
	'performance.checkInReminderDays': 14,
	'performance.assistantEnabled': false,
	'performance.minGroupSize': 5,
	'performance.bonusApprovers': { employeeIds: [], teamIds: [] }
};

/** A kernel registry, filled from the configured plugin list as at boot. */
function bootRegistry<T extends { onModuleInit(): void }>(Registry: new () => T): T {
	const registry = new Registry();
	registry.onModuleInit();
	return registry;
}

describe('PerformanceReviewsPlugin', () => {
	it('adds FEATURE_PERFORMANCE_REVIEWS to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect(features.codes).toEqual(['FEATURE_PERFORMANCE_REVIEWS']);
		expect(features.find('FEATURE_PERFORMANCE_REVIEWS').defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(PerformanceReviewsFeatures.PERFORMANCE_REVIEWS).toBe('FEATURE_PERFORMANCE_REVIEWS');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_PERFORMANCE_REVIEWS');
	});

	it('declares the performance.* organization settings with their defaults', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect([...settings.keys].sort()).toEqual(Object.keys(DEFAULTS).sort());
		expect(Object.values(PerformanceReviewsSettingKeys).sort()).toEqual(Object.keys(DEFAULTS).sort());
		for (const [key, value] of Object.entries(DEFAULTS)) {
			expect({ key, scope: settings.find(key).scope }).toEqual({ key, scope: 'ORGANIZATION' });
			expect({ key, value: settings.decode(key, undefined) }).toEqual({ key, value });
			expect(settings.find(key).description.length).toBeGreaterThan(0);
		}
	});

	it('hands both ORMs, the tenant export and the tenant import its eight entities, none left out', () => {
		const entities = getEntitiesFromPlugins([PerformanceReviewsPlugin]);

		expect(entities.map((entity) => entity.name)).toEqual([
			'FocusArea',
			'RatingCriterion',
			'RatingScale',
			'ReviewTemplate',
			'ReviewTemplatePosition',
			'GoalPerformance',
			'KeyResultRollup',
			'KeyResultMetric'
		]);
		expect(entities.filter((entity) => isExportSkipped(entity as never))).toEqual([]);
	});

	it('hands the platform its tables, the seed of its feature row and the grant step, in that order', () => {
		const migrations = getMigrationsFromPlugins([PerformanceReviewsPlugin]);

		expect(migrations.map((migration) => migration.name)).toEqual([
			'CreatePerformanceSetupTables1791000027100',
			'CreateGoalPerformanceTables1791000027110',
			'SeedPerformanceReviewsFeature1791000027190',
			'SeedPerformanceReviewsRolePermissions1791000027195'
		]);
	});

	it('adds no subscriber and no global module', () => {
		expect(getSubscribersFromPlugins([PerformanceReviewsPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, PerformanceReviewsModule)).toBeUndefined();
	});

	it('answers 404 on every controller while the feature is off, through the guard of the feature', () => {
		const controllers: object[] = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, PerformanceReviewsModule);

		expect(controllers.length).toBeGreaterThan(0);
		for (const controller of controllers) {
			expect(Reflect.getMetadata(FEATURE_METADATA, controller)).toBe('FEATURE_PERFORMANCE_REVIEWS');
			expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toContain(FeatureFlagGuard);
		}
	});

	it('provides and exports the repositories of every entity in both ORMs', () => {
		const names = getEntitiesFromPlugins([PerformanceReviewsPlugin]).flatMap((entity) => [
			`TypeOrm${entity.name}Repository`,
			`MikroOrm${entity.name}Repository`
		]);
		for (const list of [MODULE_METADATA.PROVIDERS, MODULE_METADATA.EXPORTS]) {
			const classes: Array<{ name: string }> = Reflect.getMetadata(list, PerformanceReviewsModule);
			expect(classes.map((provider) => provider.name)).toEqual(expect.arrayContaining(names));
		}
	});
});
