import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { AdminJobSummary } from '../admin-job-summary.entity';

export class MikroOrmAdminJobSummaryRepository extends MikroOrmBaseEntityRepository<AdminJobSummary> {}
