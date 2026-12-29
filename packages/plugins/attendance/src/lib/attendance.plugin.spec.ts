/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's feature and setting
 * registries, built from a configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./attendance.plugin').AttendancePlugin] })
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { ATTENDANCE_LIMITS, FeatureEnum } from '@gauzy/contracts';
import { COMMERCE_CATALOGUE } from '@gauzy/core/src/lib/feature/commerce-feature-catalogue';
import { getEntitiesFromPlugins, getMigrationsFromPlugins, getSubscribersFromPlugins } from '@gauzy/plugin';
import { ATTENDANCE_FEATURE_ROWS, AttendanceFeatures } from './attendance.features';
import { AttendanceModule } from './attendance.module';
import { AttendancePlugin } from './attendance.plugin';
import { ATTENDANCE_BRANCH_OVERRIDES_KEY, AttendanceSettingKeys } from './attendance.settings';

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

const CODES = ['FEATURE_ATTENDANCE', 'FEATURE_TEAMS_PEOPLE_SELF_SERVICE'];

/** The settings of the plan, without the prefix they share. */
const SETTINGS = [
	'absentDelayDays',
	'allowSeveralShiftsPerDay',
	'branchOverrides',
	'channels',
	'conflictToleranceMinutes',
	'coordinateRetentionDays',
	'dayBoundaryHour',
	'defaultBreakMinutes',
	'defaultEnd',
	'defaultStart',
	'deviceMaxWaitMinutes',
	'escalationHours',
	'exceptionRules',
	'fullDayMinutes',
	'halfDayMinutes',
	'keepCoordinates',
	'locationMode',
	'manualTimeMode',
	'offlineMaxAgeDays',
	'presenceVisibility',
	'reminderMinutes',
	'sources'
];

describe('AttendancePlugin', () => {
	it('adds attendance and the self-service switch to the feature catalogue, off for every tenant', () => {
		const features = bootRegistry(PluginFeatureRegistry);

		expect([...features.codes]).toEqual(CODES);
		expect(CODES.map((code) => features.find(code).defaultEnabled)).toEqual([false, false]);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(Object.values(AttendanceFeatures)).toEqual(CODES);
		expect(Object.values(FeatureEnum)).toEqual(expect.not.arrayContaining(CODES));
	});

	it('ships the rows a fresh installation gets from the platform catalogue', () => {
		const platformRows = COMMERCE_CATALOGUE.filter(({ code }) => CODES.includes(code));

		expect(platformRows).toEqual(ATTENDANCE_FEATURE_ROWS.map((row) => ({ ...row, defaultEnabled: false })));
	});

	it('declares the attendance settings of an organization, each described', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect([...settings.keys].sort()).toEqual(SETTINGS.map((name) => `attendance.${name}`));
		for (const key of settings.keys) {
			const { scope, description, secret } = settings.find(key);
			expect({ key, scope, secret }).toEqual({ key, scope: 'ORGANIZATION', secret: undefined });
			expect(description.length).toBeGreaterThan(0);
		}
	});

	it('starts an organization without a location check, without coordinates and with nothing accepted unseen', () => {
		const settings = bootRegistry(PluginSettingRegistry);
		const valueOf = (key: string) => settings.decode(key, undefined);

		expect(valueOf(AttendanceSettingKeys.locationMode)).toBe('OFF');
		expect(valueOf(AttendanceSettingKeys.keepCoordinates)).toBe(false);
		expect(valueOf(AttendanceSettingKeys.coordinateRetentionDays)).toBe(30);
		expect(valueOf(AttendanceSettingKeys.exceptionRules)).toMatchObject({ autoAccept: [] });
		expect(valueOf(AttendanceSettingKeys.presenceVisibility)).toBe('MANAGERS');
		expect(valueOf(ATTENDANCE_BRANCH_OVERRIDES_KEY)).toEqual({});
		expect(ATTENDANCE_LIMITS.maxCoordinateRetentionDays).toBeGreaterThanOrEqual(30);
	});

	it('expects no start and no end of a day, and follows the standard hours, until an administrator sets them', () => {
		const settings = bootRegistry(PluginSettingRegistry);
		const unset = [
			AttendanceSettingKeys.defaultStart,
			AttendanceSettingKeys.defaultEnd,
			AttendanceSettingKeys.fullDayMinutes,
			AttendanceSettingKeys.halfDayMinutes
		];

		expect(unset.map((key) => settings.decode(key, undefined))).toEqual([null, null, null, null]);
		expect(settings.decode(AttendanceSettingKeys.fullDayMinutes, '456')).toBe(456);
		expect(settings.decode(AttendanceSettingKeys.sources, 'CHECK_IN,TRACKED_TIME')).toEqual([
			'CHECK_IN',
			'TRACKED_TIME'
		]);
	});

	it('changes nothing for a tenant on its own: no table, subscriber, provider or global module', () => {
		expect(getEntitiesFromPlugins([AttendancePlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([AttendancePlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, AttendanceModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AttendanceModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, AttendanceModule) ?? []).toEqual([]);
	});

	it('hands the platform the seed of its feature rows', () => {
		expect(getMigrationsFromPlugins([AttendancePlugin]).map(({ name }) => name)).toEqual([
			'SeedAttendanceFeatures1791000096190'
		]);
	});
});
