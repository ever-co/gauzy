import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeePreviousEmployment } from '../entities/employee-previous-employment.entity';

@Injectable()
export class TypeOrmEmployeePreviousEmploymentRepository extends Repository<EmployeePreviousEmployment> {
	constructor(
		@InjectRepository(EmployeePreviousEmployment) readonly repository: Repository<EmployeePreviousEmployment>
	) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
