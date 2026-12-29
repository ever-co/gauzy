import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeePersonalDetail } from '../entities/employee-personal-detail.entity';

@Injectable()
export class TypeOrmEmployeePersonalDetailRepository extends Repository<EmployeePersonalDetail> {
	constructor(@InjectRepository(EmployeePersonalDetail) readonly repository: Repository<EmployeePersonalDetail>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
