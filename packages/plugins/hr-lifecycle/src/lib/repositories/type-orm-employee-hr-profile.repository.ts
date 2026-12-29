import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeeHrProfile } from '../entities/employee-hr-profile.entity';

@Injectable()
export class TypeOrmEmployeeHrProfileRepository extends Repository<EmployeeHrProfile> {
	constructor(@InjectRepository(EmployeeHrProfile) readonly repository: Repository<EmployeeHrProfile>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
