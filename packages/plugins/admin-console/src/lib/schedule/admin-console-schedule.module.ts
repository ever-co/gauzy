import { Module } from '@nestjs/common';
import { JobExecutionModule } from '@gauzy/core';
import { AdminDeadLetterStoreService } from '../dead-letters/admin-dead-letter-store.service';
import { AdminErrorCaptureModule } from '../errors/admin-error-capture.module';
import { ADMIN_ERROR_ENTITIES } from '../errors/admin-errors-data.module';
import { ADMIN_JOB_ENTITIES, AdminJobsDataModule } from '../jobs/admin-jobs-data.module';
import { ADMIN_WORKER_ENTITIES, AdminWorkersDataModule } from '../workers/admin-workers-data.module';
import { ADMIN_CONSOLE_NODE_ID, adminConsoleNodeId } from './admin-console-node';
import { AdminConsoleScheduleBootstrap } from './admin-console-schedule.bootstrap';
import { AdminConsoleUsage } from './admin-console-usage';
import { AdminFailureImportPass } from './admin-failure-import-pass';
import { AdminFailureImporter } from './admin-failure-importer';
import { AdminJobGate } from './admin-job-gate';
import { AdminJobSummaryRefresher } from './admin-job-summary-refresher';
import { AdminRunRequestTaker } from './admin-run-request-taker';
import { AdminWorkerHeartbeatWriter } from './admin-worker-heartbeat-writer';

/** The tables the worker's half reads and writes, in both ORMs. */
export const ADMIN_CONSOLE_SCHEDULE_ENTITIES = [
	...ADMIN_JOB_ENTITIES,
	...ADMIN_WORKER_ENTITIES,
	...ADMIN_ERROR_ENTITIES
];

/**
 * The console's worker half: the job gate, the run request taker, the heartbeat, the job summaries and the import of
 * failed runs and dead letters into the error log, each acting only while a tenant uses the console. It needs the
 * scheduler's root (`SchedulerModule.forRoot`, global), which the worker registers, and the TypeORM connection, which
 * both ORM modes keep. `JobExecutionModule` provides the dead-letter store's repositories, and
 * `AdminErrorCaptureModule` the error log's sink and its flush.
 */
@Module({
	imports: [AdminJobsDataModule, AdminWorkersDataModule, JobExecutionModule, AdminErrorCaptureModule],
	providers: [
		{ provide: ADMIN_CONSOLE_NODE_ID, useFactory: adminConsoleNodeId },
		AdminConsoleUsage,
		AdminJobGate,
		AdminRunRequestTaker,
		AdminWorkerHeartbeatWriter,
		AdminJobSummaryRefresher,
		AdminConsoleScheduleBootstrap,
		AdminDeadLetterStoreService,
		AdminFailureImporter,
		AdminFailureImportPass
	]
})
export class AdminConsoleScheduleModule {}
