import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeeEmergencyContact } from '../entities/employee-emergency-contact.entity';

@Injectable()
export class TypeOrmEmployeeEmergencyContactRepository extends Repository<EmployeeEmergencyContact> {
	constructor(@InjectRepository(EmployeeEmergencyContact) readonly repository: Repository<EmployeeEmergencyContact>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
