/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's feature and setting
 * registries, built from a configured plugin list that holds this plugin only, and the entity and migration lists the
 * platform hands both ORMs, the tenant export and the tenant import.
 */
// The core barrel boots the whole application graph; the plugin needs its decorators and migration helpers only.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/hr-core-stand-in').hrCoreStandIn());
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./hr-lifecycle.plugin').HrLifecyclePlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getMigrationsFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { HrLifecycleFeatures } from './hr-lifecycle.features';
import { HrLifecycleModule } from './hr-lifecycle.module';
import { HrLifecyclePlugin } from './hr-lifecycle.plugin';
import { HrLifecycleSettingKeys } from './hr-lifecycle.settings';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');
type SkipExport = typeof import('@gauzy/core/src/lib/export-import/skip-export.decorator');

const { PluginFeatureRegistry, PluginSettingRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);
const { isExportSkipped } = jest.requireActual<SkipExport>('@gauzy/core/src/lib/export-import/skip-export.decorator');

/** What each setting answers for an organization that stored nothing. */
const DEFAULTS: Record<string, unknown> = {
	'hr.numberingMode': 'SERIES',
	'hr.sequenceId': undefined,
	'hr.retirementAge': 60,
	'hr.retirementOverrides': [],
	'hr.spanMin': 3,
	'hr.spanMax': 10,
	'hr.chartVisibleToAll': false,
	'hr.crossOrganizationReporting': false,
	'hr.selfEditableFields': [
		'personalPhone',
		'personalEmail',
		'addresses',
		'emergencyContacts',
		'education',
		'previousEmployment',
		'payAccounts'
	],
	'hr.birthdaySharing': true,
	'hr.reminderOffsets': { probationReview: 14, documentExpiry: 30, interview: 1 },
	'hr.retention': undefined,
	'hr.suspendedKeepsSignIn': true,
	'hr.employeesSeeAccessLog': false,
	'hr.eventKindsRequiringApproval': [],
	'hr.refuseInactiveDates': false,
	'hr.reportingLineInManagerScope': false
};

/** A kernel registry, filled from the configured plugin list as at boot. */
function bootRegistry<T extends { onModuleInit(): void }>(Registry: new () => T): T {
	const registry = new Registry();
	registry.onModuleInit();
	return registry;
}

describe('HrLifecyclePlugin', () => {
	it('adds FEATURE_HR_LIFECYCLE to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect(features.codes).toEqual(['FEATURE_HR_LIFECYCLE']);
		expect(features.find('FEATURE_HR_LIFECYCLE').defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(HrLifecycleFeatures.HR_LIFECYCLE).toBe('FEATURE_HR_LIFECYCLE');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_HR_LIFECYCLE');
	});

	it('declares the hr.* organization settings with their defaults', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect([...settings.keys].sort()).toEqual(Object.keys(DEFAULTS).sort());
		expect(Object.values(HrLifecycleSettingKeys).sort()).toEqual(Object.keys(DEFAULTS).sort());
		for (const [key, value] of Object.entries(DEFAULTS)) {
			expect({ key, scope: settings.find(key).scope }).toEqual({ key, scope: 'ORGANIZATION' });
			expect({ key, value: settings.decode(key, undefined) }).toEqual({ key, value });
			expect(settings.find(key).description.length).toBeGreaterThan(0);
		}
	});

	it('hands both ORMs, the tenant export and the tenant import its twelve entities, none left out', () => {
		const entities = getEntitiesFromPlugins([HrLifecyclePlugin]);

		expect(entities.map((entity) => entity.name)).toEqual([
			'OrganizationBranch',
			'EmployeeHrProfile',
			'EmployeePersonalDetail',
			'EmployeeEmergencyContact',
			'EmployeeEducation',
			'EmployeePreviousEmployment',
			'EmployeeExternalId',
			'EmployeeGroup',
			'EmployeeGroupMember',
			'HrApprover',
			'HrPositionSkill',
			'EmployeeSkillRating'
		]);
		expect(entities.filter((entity) => isExportSkipped(entity as never))).toEqual([]);
	});

	it('hands the platform its tables, the seed of its feature row and the grant step, in that order', () => {
		const migrations = getMigrationsFromPlugins([HrLifecyclePlugin]);

		expect(migrations.map((migration) => migration.name)).toEqual([
			'CreateHrRecordTables1791000095100',
			'SeedHrLifecycleFeature1791000095190',
			'SeedHrLifecycleRolePermissions1791000095195'
		]);
	});

	it('changes nothing for a tenant on its own: no route, subscriber or global module', () => {
		expect(getSubscribersFromPlugins([HrLifecyclePlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, HrLifecycleModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, HrLifecycleModule) ?? []).toEqual([]);
	});

	it('provides and exports the repositories of every entity in both ORMs', () => {
		const names = getEntitiesFromPlugins([HrLifecyclePlugin]).flatMap((entity) => [
			`TypeOrm${entity.name}Repository`,
			`MikroOrm${entity.name}Repository`
		]);
		for (const list of [MODULE_METADATA.PROVIDERS, MODULE_METADATA.EXPORTS]) {
			const classes: Array<{ name: string }> = Reflect.getMetadata(list, HrLifecycleModule);
			expect(classes.map((provider) => provider.name)).toEqual(names);
		}
	});
});
