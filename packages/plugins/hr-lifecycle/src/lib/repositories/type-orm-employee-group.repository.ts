import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeeGroup } from '../entities/employee-group.entity';

@Injectable()
export class TypeOrmEmployeeGroupRepository extends Repository<EmployeeGroup> {
	constructor(@InjectRepository(EmployeeGroup) readonly repository: Repository<EmployeeGroup>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
