import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { EmployeeGroup } from '../entities/employee-group.entity';

export class MikroOrmEmployeeGroupRepository extends MikroOrmBaseEntityRepository<EmployeeGroup> {}
