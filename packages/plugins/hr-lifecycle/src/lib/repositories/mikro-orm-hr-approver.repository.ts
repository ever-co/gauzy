import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { HrApprover } from '../entities/hr-approver.entity';

export class MikroOrmHrApproverRepository extends MikroOrmBaseEntityRepository<HrApprover> {}
