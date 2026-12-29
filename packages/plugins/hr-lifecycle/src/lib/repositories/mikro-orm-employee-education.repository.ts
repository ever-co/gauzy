import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { EmployeeEducation } from '../entities/employee-education.entity';

export class MikroOrmEmployeeEducationRepository extends MikroOrmBaseEntityRepository<EmployeeEducation> {}
