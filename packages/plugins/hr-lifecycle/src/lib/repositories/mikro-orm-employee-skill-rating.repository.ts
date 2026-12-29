import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { EmployeeSkillRating } from '../entities/employee-skill-rating.entity';

export class MikroOrmEmployeeSkillRatingRepository extends MikroOrmBaseEntityRepository<EmployeeSkillRating> {}
