import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminJobSummary } from '../admin-job-summary.entity';

@Injectable()
export class TypeOrmAdminJobSummaryRepository extends Repository<AdminJobSummary> {
	constructor(@InjectRepository(AdminJobSummary) readonly repository: Repository<AdminJobSummary>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
