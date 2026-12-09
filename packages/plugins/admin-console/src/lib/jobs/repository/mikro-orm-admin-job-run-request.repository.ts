import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { AdminJobRunRequest } from '../admin-job-run-request.entity';

export class MikroOrmAdminJobRunRequestRepository extends MikroOrmBaseEntityRepository<AdminJobRunRequest> {}
