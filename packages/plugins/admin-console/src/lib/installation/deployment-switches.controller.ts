import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PermissionsEnum } from '@gauzy/contracts';
import { FeatureFlag } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, Permissions, TenantPermissionGuard } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { DeploymentSwitchesService } from './deployment-switches.service';
import { IDeploymentSwitchView } from './installation.types';

/**
 * The deployment switches of this process, for their section of the existing features page next to the tenant and
 * organization features.
 *
 * Installation route: the console feature gates it (404 while it is off for the caller's tenant), `TENANT_SETTING`
 * names who manages settings, and the operator guard keeps it for the operator of the installation, since on a shared
 * installation a tenant's administrator must not learn which plugins the server loads. Read-only: a switch is set in
 * the environment and read at boot, and no route changes it.
 */
@ApiTags('Administration console')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard, InstallationOperatorGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Permissions(PermissionsEnum.TENANT_SETTING)
@Controller('/admin/deployment-switches')
export class DeploymentSwitchesController {
	constructor(private readonly switches: DeploymentSwitchesService) {}

	@ApiOperation({
		summary:
			'Each deployment switch: its variable, how it is set (never its value), whether this process loaded its plugins and whether the catalogue holds their features.'
	})
	@Header('Cache-Control', 'no-store')
	@Get()
	list(): Promise<IDeploymentSwitchView[]> {
		return this.switches.list();
	}
}
