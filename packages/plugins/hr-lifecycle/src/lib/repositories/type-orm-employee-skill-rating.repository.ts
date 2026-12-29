import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeeSkillRating } from '../entities/employee-skill-rating.entity';

@Injectable()
export class TypeOrmEmployeeSkillRatingRepository extends Repository<EmployeeSkillRating> {
	constructor(@InjectRepository(EmployeeSkillRating) readonly repository: Repository<EmployeeSkillRating>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
