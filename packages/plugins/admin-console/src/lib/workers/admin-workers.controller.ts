import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FeatureFlag } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, Permissions, TenantPermissionGuard } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminConsolePermissions } from '../admin-console.permissions';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { AdminWorkersService } from './admin-workers.service';
import { IAdminQueues, IAdminWorker } from './admin-workers.types';

/**
 * The workers and queues pages of the installation: every process with its last report and whether it is lost, and
 * each queue's counts with the outbox and webhook backlog.
 *
 * Installation routes, guarded as the jobs monitor is: the console feature gates them (404 while it is off for the
 * caller's tenant), `ADMIN_JOBS_VIEW` names who may read them, and the operator guard keeps them for the operator of
 * the installation.
 */
@ApiTags('Administration console')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard, InstallationOperatorGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Permissions(AdminConsolePermissions.ADMIN_JOBS_VIEW)
@Controller('/admin')
export class AdminWorkersController {
	constructor(private readonly workers: AdminWorkersService) {}

	@ApiOperation({
		summary: 'Every process with its last report, the most recent first; silent for 2 minutes is lost.'
	})
	@Header('Cache-Control', 'no-store')
	@Get('workers')
	listWorkers(): Promise<IAdminWorker[]> {
		return this.workers.listWorkers();
	}

	@ApiOperation({ summary: "Each queue's counts, or inline mode, with the outbox and webhook backlog." })
	@Header('Cache-Control', 'no-store')
	@Get('queues')
	readQueues(): Promise<IAdminQueues> {
		return this.workers.readQueues();
	}
}
