import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { FeatureModule, JobExecutionModule, RolePermissionModule, TenantSettingModule } from '@gauzy/core';
import { AdminDeadLetterStoreService } from './dead-letters/admin-dead-letter-store.service';
import { AdminDeadLettersController } from './dead-letters/admin-dead-letters.controller';
import { AdminDeadLettersService } from './dead-letters/admin-dead-letters.service';
import { AdminErrorCaptureModule } from './errors/admin-error-capture.module';
import { ADMIN_ERROR_ENTITIES } from './errors/admin-errors-data.module';
import { ADMIN_JOB_ENTITIES, AdminJobsDataModule } from './jobs/admin-jobs-data.module';
import { AdminJobsController } from './jobs/admin-jobs.controller';
import { AdminJobsService } from './jobs/admin-jobs.service';
import { AdminSettingsModule } from './settings-hub/admin-settings.module';
import { AdminUsersModule } from './users/admin-users.module';
import { AdminPluginsController } from './workers/admin-plugins.controller';
import { AdminQueueReader } from './workers/admin-queue-reader.service';
import { ADMIN_WORKER_ENTITIES, AdminWorkersDataModule } from './workers/admin-workers-data.module';
import { AdminWorkersController } from './workers/admin-workers.controller';
import { AdminWorkersService } from './workers/admin-workers.service';
import { BacklogCardsService } from './workers/backlog-cards.service';

/** The tables the console maps, in both ORMs. */
export const ADMIN_CONSOLE_ENTITIES = [...ADMIN_JOB_ENTITIES, ...ADMIN_WORKER_ENTITIES, ...ADMIN_ERROR_ENTITIES];

/**
 * The console's Nest wiring. Every controller it declares is guarded by `TenantPermissionGuard`, `PermissionGuard`
 * and `FeatureFlagGuard` with `FEATURE_ADMIN_CONSOLE`, so a tenant with the feature off is answered 404.
 *
 * `AdminJobsDataModule` provides the jobs tables and the run ledger reads, `AdminWorkersDataModule` the heartbeats,
 * `JobExecutionModule` the dead-letter store's repositories, `DiscoveryModule` the providers the queue reader finds
 * this process's queues among, `FeatureModule` and `RolePermissionModule` the services the feature and permission
 * guards resolve, `TenantSettingModule` the tenant count the operator guard reads, and `AdminSettingsModule` the
 * settings hub, deployment switches and installation settings routes. `AdminUsersModule` declares no route: it
 * answers the sign-in facts the core user list routes add when asked, and only for a tenant with the feature on.
 * `AdminErrorCaptureModule` binds the error log's sink the global filters report server errors to, and writes them
 * while a tenant uses the console.
 */
@Module({
	imports: [
		AdminJobsDataModule,
		AdminWorkersDataModule,
		JobExecutionModule,
		DiscoveryModule,
		FeatureModule,
		RolePermissionModule,
		TenantSettingModule,
		AdminSettingsModule,
		AdminUsersModule,
		AdminErrorCaptureModule
	],
	controllers: [AdminJobsController, AdminDeadLettersController, AdminWorkersController, AdminPluginsController],
	providers: [
		AdminJobsService,
		AdminDeadLetterStoreService,
		AdminDeadLettersService,
		AdminQueueReader,
		BacklogCardsService,
		AdminWorkersService
	],
	exports: [AdminJobsDataModule]
})
export class AdminConsoleModule {}
