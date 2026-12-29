import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TimeOffPolicyAssignment } from '../time-off-policy-assignment.entity';

@Injectable()
export class TypeOrmTimeOffPolicyAssignmentRepository extends Repository<TimeOffPolicyAssignment> {
	constructor(@InjectRepository(TimeOffPolicyAssignment) readonly repository: Repository<TimeOffPolicyAssignment>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
