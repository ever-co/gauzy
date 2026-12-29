import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HrApprover } from '../entities/hr-approver.entity';

@Injectable()
export class TypeOrmHrApproverRepository extends Repository<HrApprover> {
	constructor(@InjectRepository(HrApprover) readonly repository: Repository<HrApprover>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
