import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { AdminWorkerHeartbeat } from './admin-worker-heartbeat.entity';
import { AdminWorkerHeartbeatService } from './admin-worker-heartbeat.service';
import { MikroOrmAdminWorkerHeartbeatRepository } from './repository/mikro-orm-admin-worker-heartbeat.repository';
import { TypeOrmAdminWorkerHeartbeatRepository } from './repository/type-orm-admin-worker-heartbeat.repository';

/** The table of the processes' heartbeats, in both ORMs. */
export const ADMIN_WORKER_ENTITIES = [AdminWorkerHeartbeat];

/** The processes' heartbeats: the table, its repositories and the service that writes a report. */
@Module({
	imports: [TypeOrmModule.forFeature(ADMIN_WORKER_ENTITIES), MikroOrmModule.forFeature(ADMIN_WORKER_ENTITIES)],
	providers: [
		TypeOrmAdminWorkerHeartbeatRepository,
		MikroOrmAdminWorkerHeartbeatRepository,
		AdminWorkerHeartbeatService
	],
	exports: [AdminWorkerHeartbeatService]
})
export class AdminWorkersDataModule {}
