import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeeExternalId } from '../entities/employee-external-id.entity';

@Injectable()
export class TypeOrmEmployeeExternalIdRepository extends Repository<EmployeeExternalId> {
	constructor(@InjectRepository(EmployeeExternalId) readonly repository: Repository<EmployeeExternalId>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
