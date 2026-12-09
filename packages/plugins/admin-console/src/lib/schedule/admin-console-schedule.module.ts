import { Module } from '@nestjs/common';
import { ADMIN_JOB_ENTITIES, AdminJobsDataModule } from '../jobs/admin-jobs-data.module';
import { ADMIN_WORKER_ENTITIES, AdminWorkersDataModule } from '../workers/admin-workers-data.module';
import { ADMIN_CONSOLE_NODE_ID, adminConsoleNodeId } from './admin-console-node';
import { AdminConsoleScheduleBootstrap } from './admin-console-schedule.bootstrap';
import { AdminConsoleUsage } from './admin-console-usage';
import { AdminJobGate } from './admin-job-gate';
import { AdminJobSummaryRefresher } from './admin-job-summary-refresher';
import { AdminRunRequestTaker } from './admin-run-request-taker';
import { AdminWorkerHeartbeatWriter } from './admin-worker-heartbeat-writer';

/** The tables the worker's half reads and writes, in both ORMs. */
export const ADMIN_CONSOLE_SCHEDULE_ENTITIES = [...ADMIN_JOB_ENTITIES, ...ADMIN_WORKER_ENTITIES];

/**
 * The console's worker half: the job gate, the run request taker, the heartbeat and the job summaries, each acting only
 * while a tenant uses the console. It needs the scheduler's root (`SchedulerModule.forRoot`, global), which the worker
 * registers, and the TypeORM connection, which both ORM modes keep.
 */
@Module({
	imports: [AdminJobsDataModule, AdminWorkersDataModule],
	providers: [
		{ provide: ADMIN_CONSOLE_NODE_ID, useFactory: adminConsoleNodeId },
		AdminConsoleUsage,
		AdminJobGate,
		AdminRunRequestTaker,
		AdminWorkerHeartbeatWriter,
		AdminJobSummaryRefresher,
		AdminConsoleScheduleBootstrap
	]
})
export class AdminConsoleScheduleModule {}
