import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TimeOffAssignmentRule } from '../time-off-assignment-rule.entity';

@Injectable()
export class TypeOrmTimeOffAssignmentRuleRepository extends Repository<TimeOffAssignmentRule> {
	constructor(@InjectRepository(TimeOffAssignmentRule) readonly repository: Repository<TimeOffAssignmentRule>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
