import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { JobExecutionModule } from '@gauzy/core';
import { AdminJobControl } from './admin-job-control.entity';
import { AdminJobControlService } from './admin-job-control.service';
import { AdminJobLedgerService } from './admin-job-ledger.service';
import { AdminJobRunRequest } from './admin-job-run-request.entity';
import { AdminJobRunRequestService } from './admin-job-run-request.service';
import { AdminJobSummary } from './admin-job-summary.entity';
import { AdminJobSummaryService } from './admin-job-summary.service';
import { MikroOrmAdminJobControlRepository } from './repository/mikro-orm-admin-job-control.repository';
import { MikroOrmAdminJobRunRequestRepository } from './repository/mikro-orm-admin-job-run-request.repository';
import { MikroOrmAdminJobSummaryRepository } from './repository/mikro-orm-admin-job-summary.repository';
import { TypeOrmAdminJobControlRepository } from './repository/type-orm-admin-job-control.repository';
import { TypeOrmAdminJobRunRequestRepository } from './repository/type-orm-admin-job-run-request.repository';
import { TypeOrmAdminJobSummaryRepository } from './repository/type-orm-admin-job-summary.repository';

/** The tables the console's jobs pages and the worker's half read and write, in both ORMs. */
export const ADMIN_JOB_ENTITIES = [AdminJobSummary, AdminJobControl, AdminJobRunRequest];

/**
 * The jobs data: the job summary, control and run request tables and the ledger reads, for the API's routes and the
 * worker's half alike. `JobExecutionModule` provides the run ledger's repositories.
 */
@Module({
	imports: [
		TypeOrmModule.forFeature(ADMIN_JOB_ENTITIES),
		MikroOrmModule.forFeature(ADMIN_JOB_ENTITIES),
		JobExecutionModule
	],
	providers: [
		TypeOrmAdminJobSummaryRepository,
		MikroOrmAdminJobSummaryRepository,
		TypeOrmAdminJobControlRepository,
		MikroOrmAdminJobControlRepository,
		TypeOrmAdminJobRunRequestRepository,
		MikroOrmAdminJobRunRequestRepository,
		AdminJobLedgerService,
		AdminJobSummaryService,
		AdminJobControlService,
		AdminJobRunRequestService
	],
	exports: [AdminJobLedgerService, AdminJobSummaryService, AdminJobControlService, AdminJobRunRequestService]
})
export class AdminJobsDataModule {}
