import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { EmployeePersonalDetail } from '../entities/employee-personal-detail.entity';

export class MikroOrmEmployeePersonalDetailRepository extends MikroOrmBaseEntityRepository<EmployeePersonalDetail> {}
