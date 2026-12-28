import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { EmployeeHrProfile } from '../entities/employee-hr-profile.entity';

export class MikroOrmEmployeeHrProfileRepository extends MikroOrmBaseEntityRepository<EmployeeHrProfile> {}
