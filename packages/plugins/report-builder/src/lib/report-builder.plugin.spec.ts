// The core barrel boots the whole application graph: the plugin reaches its migration helpers, and its entities
// are declared over no-op decorators (their mapping is checked under both ORMs by the entities spec).
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	MultiORMColumn: () => () => undefined,
	MultiORMEntity: () => () => undefined,
	TenantOrganizationBaseEntity: class {},
	MikroOrmBaseEntityRepository: class {}
}));

import 'reflect-metadata';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { DataSource } from 'typeorm';
import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import {
	getEntitiesFromPlugins,
	getFeaturesFromPlugins,
	getMigrationsFromPlugins,
	getPermissionsFromPlugins,
	getReportContributionsFromPlugins,
	getSettingsFromPlugins,
	getSubscribersFromPlugins,
	hasLifecycleMethod
} from '@gauzy/plugin';
import { SeedReportBuilderFeature1791000037150 } from './database/migrations/1791000037150-SeedReportBuilderFeature';
import * as platformReportCatalogue from './database/platform-report-catalogue';
import { REPORT_BUILDER_MIGRATIONS } from './database/report-builder-migrations';
import { REPORT_BUILDER_ENTITIES } from './entities';
import { ReportBuilderFeatures } from './report-builder.features';
import { ReportBuilderModule } from './report-builder.module';
import { ReportBuilderPermission, reportBuilderPermission } from './report-builder.permissions';
import { ReportBuilderPlugin } from './report-builder.plugin';
import { REPORT_BUILDER_SETTING_DEFAULTS, ReportBuilderSetting } from './report-builder.settings';

const { SUPER_ADMIN, ADMIN, MANAGER, EMPLOYEE, DATA_ENTRY, VIEWER } = RolesEnum;

describe('ReportBuilderPlugin', () => {
	it('contributes its feature, off for every tenant', () => {
		expect(getFeaturesFromPlugins([ReportBuilderPlugin])).toEqual([
			expect.objectContaining({ code: 'FEATURE_REPORT_BUILDER', defaultEnabled: false })
		]);
		expect(ReportBuilderFeatures.REPORT_BUILDER).toBe('FEATURE_REPORT_BUILDER');
	});

	it('contributes its ten permissions with their default roles, and grants outside recipients to no role', () => {
		const granted = getPermissionsFromPlugins([ReportBuilderPlugin]).map((permission) => [
			permission.value,
			permission.defaultFor
		]);

		expect(granted).toEqual([
			['REPORT_DEFINITION_VIEW', [SUPER_ADMIN, ADMIN, MANAGER, EMPLOYEE, DATA_ENTRY, VIEWER]],
			['REPORT_DEFINITION_CREATE', [SUPER_ADMIN, ADMIN, MANAGER, EMPLOYEE]],
			['REPORT_DEFINITION_SHARE', [SUPER_ADMIN, ADMIN, MANAGER]],
			['REPORT_DEFINITION_MANAGE', [SUPER_ADMIN, ADMIN]],
			['REPORT_MEASURE_MANAGE', [SUPER_ADMIN, ADMIN]],
			['REPORT_SCHEDULE_MANAGE', [SUPER_ADMIN, ADMIN, MANAGER]],
			['REPORT_SCHEDULE_EXTERNAL', []],
			['REPORT_EXPORT', [SUPER_ADMIN, ADMIN, MANAGER, EMPLOYEE]],
			['REPORT_RUN_ADMIN', [SUPER_ADMIN, ADMIN]],
			['DASHBOARD_SHARE', [SUPER_ADMIN, ADMIN, MANAGER]]
		]);
	});

	it('contributes every value its guards read, and none the platform already ships', () => {
		const contributed = getPermissionsFromPlugins([ReportBuilderPlugin]).map((permission) => permission.value);
		const builtIn: string[] = Object.values(PermissionsEnum);

		expect(contributed).toEqual(Object.values(ReportBuilderPermission));
		expect(contributed.filter((value) => builtIn.includes(value))).toEqual([]);
		expect(reportBuilderPermission('REPORT_EXPORT')).toBe('REPORT_EXPORT');
	});

	it('declares the tenant limit of schedules per user, 50 by default', () => {
		const settings = getSettingsFromPlugins([ReportBuilderPlugin]);

		expect(settings.map((setting) => [setting.key, setting.type, setting.scope, setting.default])).toEqual([
			[ReportBuilderSetting.MAX_SCHEDULES_PER_USER, 'number', 'TENANT', 50]
		]);
		expect(ReportBuilderSetting.MAX_SCHEDULES_PER_USER).toBe('reports.maxSchedulesPerUser');
		expect(REPORT_BUILDER_SETTING_DEFAULTS.maxSchedulesPerUser).toBe(50);
	});

	it('reaches nothing a tenant uses today: no route, no provider, no subscriber, nothing global, no report declaration', () => {
		expect(getSubscribersFromPlugins([ReportBuilderPlugin])).toEqual([]);
		expect(getReportContributionsFromPlugins([ReportBuilderPlugin])).toEqual([]);
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, ReportBuilderModule)).toBeUndefined();
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, ReportBuilderModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, ReportBuilderModule) ?? []).toEqual([]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, ReportBuilderModule) ?? []).toEqual([]);
	});

	it('runs its migrations, the one that gives an existing installation its catalogue row included', () => {
		expect(getMigrationsFromPlugins([ReportBuilderPlugin])).toEqual(REPORT_BUILDER_MIGRATIONS);
		expect(REPORT_BUILDER_MIGRATIONS).toContain(SeedReportBuilderFeature1791000037150);
	});

	it('maps its entities, and only its own', () => {
		expect(getEntitiesFromPlugins([ReportBuilderPlugin])).toEqual(REPORT_BUILDER_ENTITIES);
		expect(REPORT_BUILDER_ENTITIES.length).toBeGreaterThan(0);
	});

	it('files its report catalogue rows again through the seed data source when a seed rebuilt the catalogue', async () => {
		const plugin = new ReportBuilderPlugin();
		const refile = jest.spyOn(platformReportCatalogue, 'refilePlatformReportCatalogue').mockResolvedValue();
		const dataSource = {} as DataSource;

		await plugin.onPluginReportCatalogueSeed(dataSource);

		expect(hasLifecycleMethod(plugin, 'onPluginReportCatalogueSeed')).toBe(true);
		expect(refile).toHaveBeenCalledTimes(1);
		expect(refile).toHaveBeenCalledWith(dataSource);
		refile.mockRestore();
	});
});
