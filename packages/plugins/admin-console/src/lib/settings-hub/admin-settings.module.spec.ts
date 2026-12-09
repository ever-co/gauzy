/**
 * The operator guard of the installation routes is built by Nest from the module that declares them: a class named in
 * `@UseGuards()` is registered as an enhancer of that module and resolved from what the module provides and imports,
 * so the guard needs no `providers` entry, only its `TenantSettingService`, which `TenantSettingModule` exports.
 *
 * `@gauzy/core` is the pieces the routes use and stand-in modules shaped like the kernel's: its barrel boots the whole
 * application graph.
 */
jest.mock('@gauzy/config', () => ({ environment: {}, getConfig: () => ({ plugins: [] }) }));
jest.mock('@gauzy/scheduler', () => ({ isSchedulerQueueRootEnabled: () => false }));
jest.mock('@gauzy/core', () => {
	const { Module } = jest.requireActual('@nestjs/common');

	class TenantSettingService {}
	class FeatureService {}

	class FeatureModule {}
	Module({ providers: [FeatureService], exports: [FeatureService] })(FeatureModule);
	class RolePermissionModule {}
	Module({})(RolePermissionModule);
	class TenantSettingModule {}
	Module({ providers: [TenantSettingService], exports: [TenantSettingService] })(TenantSettingModule);

	return {
		...jest.requireActual('../testing/core-switch-readings').coreSwitchReadings(),
		...jest.requireActual('@gauzy/core/src/lib/core/errors/api-error-codes'),
		...jest.requireActual('@gauzy/core/src/lib/core/errors/api-exception'),
		...jest.requireActual('@gauzy/core/src/lib/bootstrap/body-parsers'),
		...jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/global-setting-writer'),
		SettingSource: jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/setting-resolution').SettingSource,
		Permissions: jest.requireActual('@gauzy/core/src/lib/shared/decorators/permissions.decorator').Permissions,
		UseValidationPipe: jest.requireActual('@gauzy/core/src/lib/shared/pipes/use-validation.pipe').UseValidationPipe,
		RequestContext: { currentUserId: jest.fn(), hasRole: jest.fn(), hasAnyPermission: jest.fn() },
		TenantPermissionGuard: class TenantPermissionGuard {},
		PermissionGuard: class PermissionGuard {},
		FeatureFlagGuard: class FeatureFlagGuard {},
		TenantSettingService,
		FeatureService,
		FeatureModule,
		RolePermissionModule,
		TenantSettingModule
	};
});

import { Module, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as core from '@gauzy/core';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { InstallationSettingsController } from '../installation/installation-settings.controller';
import { InstallationSettingsService } from '../installation/installation-settings.service';
import { AdminSettingsModule } from './admin-settings.module';

const kernel = core as unknown as { FeatureModule: Type; TenantSettingService: Type };

describe('AdminSettingsModule', () => {
	it('builds the operator guard of its installation routes with the tenant settings its imports provide', async () => {
		const app = await Test.createTestingModule({ imports: [AdminSettingsModule] }).compile();

		const guard = app.get(InstallationOperatorGuard, { strict: false });

		expect(guard).toBeInstanceOf(InstallationOperatorGuard);
		expect((guard as unknown as { tenantSettingService: unknown }).tenantSettingService).toBe(
			app.get(kernel.TenantSettingService, { strict: false })
		);
		await app.close();
	});

	it('refuses to start, rather than serve the routes unguarded, where nothing provides what the guard needs', async () => {
		class WithoutTenantSettings {}
		Module({
			imports: [kernel.FeatureModule],
			controllers: [InstallationSettingsController],
			providers: [{ provide: InstallationSettingsService, useValue: {} }]
		})(WithoutTenantSettings);

		await expect(Test.createTestingModule({ imports: [WithoutTenantSettings] }).compile()).rejects.toThrow(
			/InstallationOperatorGuard/
		);
	});
});
