/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's feature and setting
 * registries, built from a configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin needs its decorators, helpers and three entities.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./time-off-policies.plugin').TimeOffPoliciesPlugin] })
}));

import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getMetadataArgsStorage } from 'typeorm';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getMigrationsFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { TIME_OFF_LEDGER_AND_ACCRUAL_TABLES } from './database/migrations';
import { TIME_OFF_POLICIES_REPOSITORIES } from './time-off-policies-repositories';
import { TimeOffPoliciesFeatures } from './time-off-policies.features';
import { TimeOffPoliciesModule } from './time-off-policies.module';
import { TimeOffPoliciesPlugin } from './time-off-policies.plugin';
import { TimeOffPoliciesSettingKeys } from './time-off-policies.settings';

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

/** The table each of the entities is stored in. */
function tablesOf(entities: unknown[]): (string | undefined)[] {
	const { tables } = getMetadataArgsStorage();
	return entities.map((entity) => tables.find((table) => table.target === entity)?.name);
}

/** The tables of the entities the plugin contributes, in the order it contributes them. */
function contributedTables(): (string | undefined)[] {
	return tablesOf(getEntitiesFromPlugins([TimeOffPoliciesPlugin]));
}

describe('TimeOffPoliciesPlugin', () => {
	it('adds FEATURE_TIME_OFF_POLICIES to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect(features.codes).toEqual(['FEATURE_TIME_OFF_POLICIES']);
		expect(features.find('FEATURE_TIME_OFF_POLICIES').defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(TimeOffPoliciesFeatures.TIME_OFF_POLICIES).toBe('FEATURE_TIME_OFF_POLICIES');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_TIME_OFF_POLICIES');
	});

	it('has an entity for every table it creates', () => {
		const migrated = TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.map((table) => table.name);

		expect([...contributedTables()].sort()).toEqual([...migrated].sort());
	});

	it('leaves out of the tenant archive what needs a balance, which the archive does not hold, and nothing else', () => {
		const skipped = getEntitiesFromPlugins([TimeOffPoliciesPlugin]).filter((entity) => isExportSkipped(entity));
		const needBalance = TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.filter((table) =>
			table.foreignKeys.some(({ references }) => references === 'time_off_balance')
		);
		const archive = readFileSync(
			join(__dirname, '../../../../core/src/lib/export-import/repositories/repositories.service.ts'),
			'utf8'
		);

		expect(tablesOf(skipped).sort()).toEqual(needBalance.map((table) => table.name).sort());
		expect(needBalance).toHaveLength(2);
		// Once the archive holds the balances, their ledger and their accruals belong in it too.
		expect(archive).toContain('repository: this.typeOrmTimeOffPolicyRepository');
		expect(archive).not.toContain('TimeOffBalance');
	});

	it('lists a table after the ones it names, so that an import finds the rows they were given', () => {
		const order = contributedTables();
		const early = TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.flatMap((table) =>
			table.foreignKeys
				.filter(({ references }) => order.includes(references))
				.filter(({ references }) => order.indexOf(references) > order.indexOf(table.name))
				.map(({ name }) => name)
		);

		expect(early).toEqual([]);
	});

	it('provides both repositories of each entity', () => {
		const expected = getEntitiesFromPlugins([TimeOffPoliciesPlugin]).flatMap((entity) => [
			`TypeOrm${entity.name}Repository`,
			`MikroOrm${entity.name}Repository`
		]);

		expect(TIME_OFF_POLICIES_REPOSITORIES.map((repository) => repository.name)).toEqual(expected);
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, TimeOffPoliciesModule)).toEqual(
			TIME_OFF_POLICIES_REPOSITORIES
		);
	});

	it('changes nothing for a tenant on its own: no route, subscriber, hook or global module', () => {
		expect(getSubscribersFromPlugins([TimeOffPoliciesPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, TimeOffPoliciesModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, TimeOffPoliciesModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, TimeOffPoliciesModule) ?? []).toEqual([]);
	});

	it('hands the platform its tables, the seed of its feature row and the grant step of its permissions', () => {
		const migrations = getMigrationsFromPlugins([TimeOffPoliciesPlugin]);

		expect(migrations.map((migration) => migration.name)).toEqual([
			'CreateTimeOffLedgerAndAccrualTables1791000097100',
			'SeedTimeOffPoliciesFeature1791000097190',
			'SeedTimeOffPoliciesRolePermissions1791000097195'
		]);
	});

	describe('settings', () => {
		const KEYS = TimeOffPoliciesSettingKeys;

		it('are declared for every key, for each organization, with a description', () => {
			const settings = bootRegistry(PluginSettingRegistry);

			expect([...settings.keys].sort()).toEqual(Object.values(KEYS).sort());
			for (const key of Object.values(KEYS)) {
				expect({ key, scope: settings.find(key).scope }).toEqual({ key, scope: 'ORGANIZATION' });
				expect(settings.find(key).description.length).toBeGreaterThan(0);
			}
		});

		it.each([
			[KEYS.APPROVER_MANDATORY, false],
			[KEYS.BACKDATED_LIMIT_DAYS, undefined],
			[KEYS.REFUSE_OVERLAP, false],
			[KEYS.REFUSE_INACTIVE_DAYS, false],
			[KEYS.REAPPROVE_ON_GROWTH, false],
			[KEYS.FORBID_SELF_DECISION, false],
			[KEYS.ABSENCES_VISIBLE_TO_DEPARTMENT, false],
			[KEYS.HOLIDAY_DIGEST, 'NONE']
		])('%s refuses, sends and shows nothing new until an administrator sets it', (key, value) => {
			expect(bootRegistry(PluginSettingRegistry).decode(key, undefined)).toBe(value);
		});

		it.each([
			[KEYS.COMPENSATORY_THRESHOLD_HOURS, 2],
			[KEYS.APPROVAL_REMINDER_HOURS, 24],
			[KEYS.COLLISION_LOOKAHEAD_DAYS, 2],
			[KEYS.TRACKED_TIME_WINDOW_WEEKS, 8]
		])('%s starts at %d', (key, value) => {
			expect(bootRegistry(PluginSettingRegistry).decode(key, undefined)).toBe(value);
		});

		it('read what an administrator stored', () => {
			const settings = bootRegistry(PluginSettingRegistry);

			expect(settings.decode(KEYS.REFUSE_OVERLAP, 'true')).toBe(true);
			expect(settings.decode(KEYS.BACKDATED_LIMIT_DAYS, '30')).toBe(30);
			expect(settings.decode(KEYS.HOLIDAY_DIGEST, 'WEEKLY')).toBe('WEEKLY');
		});
	});
});
