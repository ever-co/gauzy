import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { AdminWorkerHeartbeat } from '../admin-worker-heartbeat.entity';

export class MikroOrmAdminWorkerHeartbeatRepository extends MikroOrmBaseEntityRepository<AdminWorkerHeartbeat> {}
