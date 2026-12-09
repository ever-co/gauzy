import {
	Body,
	Controller,
	Get,
	Header,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Put,
	Query,
	UseGuards
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IPagination } from '@gauzy/contracts';
import { FeatureFlag } from '@gauzy/common';
import {
	FeatureFlagGuard,
	PermissionGuard,
	Permissions,
	RequestContext,
	TenantPermissionGuard,
	UseValidationPipe
} from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminConsolePermissions } from '../admin-console.permissions';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { AdminJobsService, jobIdOf } from './admin-jobs.service';
import { IAdminJob, IAdminJobControlView, IAdminJobRun, IAdminJobRunRequestView } from './admin-jobs.types';
import { AdminJobControlDTO, AdminJobRunsQueryDTO } from './dto/admin-job.dto';

/**
 * The jobs monitor of the installation: the jobs with their last outcome, a job's run ledger, and the operator's
 * pause, schedule override and run now.
 *
 * Installation routes: the console feature gates them (404 while it is off for the caller's tenant), the permission
 * names who may read or act, and the operator guard keeps them for the operator of the installation, whatever
 * tenant's super admin holds the permission.
 */
@ApiTags('Administration console')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard, InstallationOperatorGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Permissions(AdminConsolePermissions.ADMIN_JOBS_VIEW)
@Controller('/admin/jobs')
export class AdminJobsController {
	constructor(private readonly jobs: AdminJobsService) {}

	@ApiOperation({ summary: "The installation's jobs with their summary, control and pending run request." })
	@Header('Cache-Control', 'no-store')
	@Get()
	list(): Promise<IAdminJob[]> {
		return this.jobs.listJobs();
	}

	@ApiOperation({ summary: 'One job with its summary, control and pending run request.' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The installation knows no such job.' })
	@Header('Cache-Control', 'no-store')
	@Get(':jobId')
	detail(@Param('jobId') jobId: string): Promise<IAdminJob> {
		return this.jobs.findJob(jobIdOf(jobId));
	}

	@ApiOperation({ summary: "A page of the job's run ledger, newest first, by status, trigger and start." })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'The installation knows no such job.' })
	@Header('Cache-Control', 'no-store')
	@UseValidationPipe({ transform: true, whitelist: true })
	@Get(':jobId/runs')
	runs(@Param('jobId') jobId: string, @Query() query: AdminJobRunsQueryDTO): Promise<IPagination<IAdminJobRun>> {
		return this.jobs.listRuns(jobIdOf(jobId), query);
	}

	@ApiOperation({ summary: 'Pause or resume the job, or set or clear its schedule override.' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'ADMIN_SCHEDULE_INVALID: no job can run on it.' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The control changed since the stated version.' })
	@Permissions(AdminConsolePermissions.ADMIN_JOBS_MANAGE)
	@UseValidationPipe({ transform: true, whitelist: true })
	@Put(':jobId/control')
	control(@Param('jobId') jobId: string, @Body() body: AdminJobControlDTO): Promise<IAdminJobControlView> {
		return this.jobs.changeControl(jobIdOf(jobId), body, RequestContext.currentUserId());
	}

	@ApiOperation({ summary: 'Ask the process that holds the job to run it now.' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The run is requested.' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'A run of the job is in flight or already requested.' })
	@Permissions(AdminConsolePermissions.ADMIN_JOBS_MANAGE)
	@HttpCode(HttpStatus.ACCEPTED)
	@Post(':jobId/run')
	run(@Param('jobId') jobId: string): Promise<IAdminJobRunRequestView> {
		return this.jobs.requestRun(jobIdOf(jobId), RequestContext.currentUserId());
	}
}
