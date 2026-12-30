import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeeGroupMember } from '../entities/employee-group-member.entity';

@Injectable()
export class TypeOrmEmployeeGroupMemberRepository extends Repository<EmployeeGroupMember> {
	constructor(@InjectRepository(EmployeeGroupMember) readonly repository: Repository<EmployeeGroupMember>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
