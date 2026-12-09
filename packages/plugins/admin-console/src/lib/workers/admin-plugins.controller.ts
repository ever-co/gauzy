import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FeatureFlag } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, Permissions, TenantPermissionGuard } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminConsolePermissions } from '../admin-console.permissions';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { AdminWorkersService } from './admin-workers.service';
import { IAdminProcessPlugins } from './admin-workers.types';

/**
 * The plugins page of the installation: the plugins each live process loaded, as its heartbeat reports them.
 *
 * An installation route, guarded as the workers page is: the console feature, `ADMIN_JOBS_VIEW` and the operator of
 * the installation.
 */
@ApiTags('Administration console')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard, InstallationOperatorGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Permissions(AdminConsolePermissions.ADMIN_JOBS_VIEW)
@Controller('/admin/plugins')
export class AdminPluginsController {
	constructor(private readonly workers: AdminWorkersService) {}

	@ApiOperation({ summary: 'The plugins each live process loaded, as its last heartbeat states them.' })
	@Header('Cache-Control', 'no-store')
	@Get()
	list(): Promise<IAdminProcessPlugins[]> {
		return this.workers.listPlugins();
	}
}
