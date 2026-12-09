import { Body, Controller, Get, Header, HttpStatus, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PermissionsEnum } from '@gauzy/contracts';
import { FeatureFlag } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, Permissions, TenantPermissionGuard, UseValidationPipe } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { InstallationSettingsUpdateDTO } from './dto/installation-settings-update.dto';
import { InstallationSettingsService } from './installation-settings.service';
import { IInstallationSettingView } from './installation.types';

/**
 * The installation settings page: the effective configuration with the source of each value, and the values the
 * platform reads from the installation's global settings, which the operator changes here.
 *
 * Installation route: the console feature gates it (404 while it is off for the caller's tenant), `GLOBAL_SETTING`
 * names who may read the installation's settings, as on `GET /tenant-setting/global`, and the operator guard keeps it
 * for the operator of the installation, whatever tenant's super admin holds the permission.
 */
@ApiTags('Administration console')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard, InstallationOperatorGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Permissions(PermissionsEnum.GLOBAL_SETTING)
@Controller('/admin/installation/settings')
export class InstallationSettingsController {
	constructor(private readonly settings: InstallationSettingsService) {}

	@ApiOperation({ summary: 'The effective configuration with its sources; a secret says only whether it is set.' })
	@Header('Cache-Control', 'no-store')
	@Get()
	list(): Promise<IInstallationSettingView[]> {
		return this.settings.list();
	}

	@ApiOperation({ summary: "Change the values the platform reads from the installation's global settings." })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'A key the console cannot change, or a value not of its kind; nothing is written.'
	})
	@Header('Cache-Control', 'no-store')
	@UseValidationPipe({ transform: true, whitelist: true })
	@Put()
	update(@Body() body: InstallationSettingsUpdateDTO): Promise<IInstallationSettingView[]> {
		return this.settings.update(body.values);
	}
}
