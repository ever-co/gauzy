import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminJobControl } from '../admin-job-control.entity';

@Injectable()
export class TypeOrmAdminJobControlRepository extends Repository<AdminJobControl> {
	constructor(@InjectRepository(AdminJobControl) readonly repository: Repository<AdminJobControl>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
