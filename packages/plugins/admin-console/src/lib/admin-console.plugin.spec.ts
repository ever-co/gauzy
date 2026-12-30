/**
 * The console's contributions, read the way the platform catalogues read them at boot: the permission, feature and
 * setting registries of the kernel, built from the configured plugin list.
 *
 * `@gauzy/core` is the shared migration helpers here, the only part of it the plugin's migration calls: its barrel
 * boots the whole application graph. The module graph (controllers, services, entities) is not needed to read the
 * plugin's metadata, so the module stands in with classes named as its entities.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('./admin-console.module', () => {
	class AdminJobSummary {}
	class AdminJobControl {}
	class AdminJobRunRequest {}
	class AdminWorkerHeartbeat {}
	class AdminErrorGroup {}
	class AdminErrorOccurrence {}
	class AdminConsoleModule {}
	return {
		AdminConsoleModule,
		ADMIN_CONSOLE_ENTITIES: [
			AdminJobSummary,
			AdminJobControl,
			AdminJobRunRequest,
			AdminWorkerHeartbeat,
			AdminErrorGroup,
			AdminErrorOccurrence
		]
	};
});
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./admin-console.plugin').AdminConsolePlugin] })
}));

import { FeatureEnum, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getEntitiesFromPlugins, getMigrationsFromPlugins } from '@gauzy/plugin';
import { AdminConsolePlugin } from './admin-console.plugin';
import { AdminConsoleFeatures } from './admin-console.features';
import { AdminConsolePermissions } from './admin-console.permissions';
import {
	ADMIN_BACKUP_POLICY_DEFAULTS,
	ADMIN_TELEMETRY_DEFAULTS,
	AdminConsoleSettingKeys
} from './admin-console.settings';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');
type Registry = { onModuleInit(): void };

const { PluginFeatureRegistry, PluginPermissionRegistry, PluginSettingRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);

/** A kernel registry, built from the configured plugin list as at boot. */
function built<T extends Registry>(Type: new () => T): T {
	const registry = new Type();
	registry.onModuleInit();
	return registry;
}

/** The fifteen keys of the plan, with the roles that receive each on a new tenant. */
const EXPECTED_GRANTS: Record<string, string[]> = {
	ADMIN_CONSOLE_VIEW: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER],
	ADMIN_SETUP_RUN: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN],
	ADMIN_ONBOARDING_MANAGE: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN],
	ADMIN_NAVIGATION_MANAGE: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN],
	ADMIN_TRANSLATIONS_MANAGE: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN],
	ADMIN_TELEMETRY_MANAGE: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN],
	ADMIN_BACKUPS_MANAGE: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN],
	ADMIN_RESTORE_RUN: [RolesEnum.SUPER_ADMIN],
	ADMIN_CONFIG_SNAPSHOTS_MANAGE: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN],
	ADMIN_ERRORS_VIEW: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN],
	ADMIN_JOBS_VIEW: [RolesEnum.SUPER_ADMIN],
	ADMIN_JOBS_MANAGE: [RolesEnum.SUPER_ADMIN],
	ADMIN_HEALTH_VIEW: [RolesEnum.SUPER_ADMIN],
	ADMIN_HEALTH_MANAGE: [RolesEnum.SUPER_ADMIN],
	ADMIN_OPERATIONS_RUN: [RolesEnum.SUPER_ADMIN]
};

describe('AdminConsolePlugin contributions', () => {
	it('adds FEATURE_ADMIN_CONSOLE to the feature catalogue, off for every tenant', () => {
		const features = built(PluginFeatureRegistry);

		expect(features.codes).toEqual(['FEATURE_ADMIN_CONSOLE']);
		expect(features.find('FEATURE_ADMIN_CONSOLE').defaultEnabled).toBe(false);
		expect(features.findUnsatisfiedDependencies(Object.values(FeatureEnum))).toEqual([]);
		expect(AdminConsoleFeatures.ADMIN_CONSOLE).toBe('FEATURE_ADMIN_CONSOLE');
		expect(Object.values(FeatureEnum)).not.toContain('FEATURE_ADMIN_CONSOLE');
	});

	it('adds the fifteen console permissions to the permission catalogue, none of them a built-in one', () => {
		const permissions = built(PluginPermissionRegistry);

		expect([...permissions.values].sort()).toEqual(Object.keys(EXPECTED_GRANTS).sort());
		expect(Object.values(AdminConsolePermissions).sort()).toEqual(Object.keys(EXPECTED_GRANTS).sort());
		for (const value of permissions.values) {
			expect(Object.values(PermissionsEnum)).not.toContain(value);
			expect(permissions.find(value).group).toBe('ADMINISTRATION');
		}
	});

	it('grants the console keys by default as the plan states, and none to employees', () => {
		const permissions = built(PluginPermissionRegistry);

		for (const [value, roles] of Object.entries(EXPECTED_GRANTS)) {
			expect({ value, roles: [...permissions.find(value).defaultFor].sort() }).toEqual({
				value,
				roles: [...roles].sort()
			});
		}
		const grantedToEmployees = permissions.all.filter((entry) => entry.defaultFor.includes(RolesEnum.EMPLOYEE));
		expect(grantedToEmployees).toEqual([]);
	});

	it('declares the admin.telemetry.* and admin.backup.* tenant settings with their defaults', () => {
		const settings = built(PluginSettingRegistry);

		expect([...settings.keys].sort()).toEqual(Object.values(AdminConsoleSettingKeys).sort());
		for (const key of settings.keys) {
			expect(key).toMatch(/^admin\.(telemetry|backup)\.[a-zA-Z]+$/);
			expect(settings.find(key).scope).toBe('TENANT');
		}
		expect(settings.decode(AdminConsoleSettingKeys.TELEMETRY_SHARE_USAGE, undefined)).toBe(true);
		expect(settings.decode(AdminConsoleSettingKeys.TELEMETRY_SHARE_PERSONA, undefined)).toBe(false);
		expect(settings.decode(AdminConsoleSettingKeys.BACKUP_SCHEDULE, undefined)).toEqual({
			frequency: 'DAILY',
			interval: 1,
			time: '02:00'
		});
		expect(settings.decode(AdminConsoleSettingKeys.BACKUP_COPIES, undefined)).toBe(7);
		expect(settings.decode(AdminConsoleSettingKeys.BACKUP_TARGET, undefined)).toBe('');
		expect(settings.decode(AdminConsoleSettingKeys.BACKUP_ENCRYPT, undefined)).toBe(true);
		expect(settings.decode(AdminConsoleSettingKeys.BACKUP_INCLUDE_FILES, undefined)).toBe(true);
		expect(ADMIN_TELEMETRY_DEFAULTS).toEqual({ shareUsage: true, sharePersona: false });
		expect(ADMIN_BACKUP_POLICY_DEFAULTS.copies).toBe(7);
	});

	it('hands the platform the job summary, control, run request, heartbeat and error log entities', () => {
		const entities = getEntitiesFromPlugins([AdminConsolePlugin]);

		expect(entities.map((entity) => entity.name)).toEqual([
			'AdminJobSummary',
			'AdminJobControl',
			'AdminJobRunRequest',
			'AdminWorkerHeartbeat',
			'AdminErrorGroup',
			'AdminErrorOccurrence'
		]);
	});

	it('hands the platform its jobs and errors migration, its feature row seed, its jobs grants and run request rule', () => {
		const migrations = getMigrationsFromPlugins([AdminConsolePlugin]);

		expect(migrations.map((migration) => migration.name)).toEqual([
			'CreateAdminJobsAndErrorsTables1791000029100',
			'SeedAdminConsoleFeature1791000029170',
			'SeedAdminJobsRolePermissions1791000029180',
			'AddAdminJobRunRequestPendingIndex1791000029190'
		]);
	});
});
