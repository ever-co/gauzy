import { Module } from '@nestjs/common';
import { FeatureModule, RolePermissionModule, TenantSettingModule } from '@gauzy/core';
import { DeploymentSwitchesController } from '../installation/deployment-switches.controller';
import { DeploymentSwitchesService } from '../installation/deployment-switches.service';
import { currentInstallationProcess, INSTALLATION_PROCESS } from '../installation/installation-process';
import { InstallationSettingsController } from '../installation/installation-settings.controller';
import { InstallationSettingsService } from '../installation/installation-settings.service';
import { SettingsHubController } from './settings-hub.controller';
import { SettingsHubRegistry } from './settings-hub.registry';
import { SettingsHubService } from './settings-hub.service';

/**
 * The console's settings pages: the settings hub, the deployment switches of the features page and the installation
 * settings. Every controller is guarded by `TenantPermissionGuard`, `PermissionGuard` and `FeatureFlagGuard` with
 * `FEATURE_ADMIN_CONSOLE`; the installation settings also by the operator guard.
 *
 * `FeatureModule` provides the feature catalogue and the feature guard's service, `RolePermissionModule` what the
 * permission guard resolves, and `TenantSettingModule` the global settings store, its operator rule and the tenant
 * count the operator guard reads.
 */
@Module({
	imports: [FeatureModule, RolePermissionModule, TenantSettingModule],
	controllers: [SettingsHubController, DeploymentSwitchesController, InstallationSettingsController],
	providers: [
		{ provide: INSTALLATION_PROCESS, useFactory: currentInstallationProcess },
		SettingsHubRegistry,
		SettingsHubService,
		DeploymentSwitchesService,
		InstallationSettingsService
	],
	exports: [SettingsHubRegistry]
})
export class AdminSettingsModule {}
