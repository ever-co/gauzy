import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminJobRunRequest } from '../admin-job-run-request.entity';

@Injectable()
export class TypeOrmAdminJobRunRequestRepository extends Repository<AdminJobRunRequest> {
	constructor(@InjectRepository(AdminJobRunRequest) readonly repository: Repository<AdminJobRunRequest>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
