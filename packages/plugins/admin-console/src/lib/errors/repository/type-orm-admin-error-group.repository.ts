import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdminErrorGroup } from '../admin-error-group.entity';

@Injectable()
export class TypeOrmAdminErrorGroupRepository extends Repository<AdminErrorGroup> {
	constructor(@InjectRepository(AdminErrorGroup) readonly repository: Repository<AdminErrorGroup>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
