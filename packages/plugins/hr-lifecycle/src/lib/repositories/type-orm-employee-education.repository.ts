import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeeEducation } from '../entities/employee-education.entity';

@Injectable()
export class TypeOrmEmployeeEducationRepository extends Repository<EmployeeEducation> {
	constructor(@InjectRepository(EmployeeEducation) readonly repository: Repository<EmployeeEducation>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
