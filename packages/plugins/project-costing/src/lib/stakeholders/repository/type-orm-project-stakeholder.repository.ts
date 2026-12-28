import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectStakeholder } from '../project-stakeholder.entity';

@Injectable()
export class TypeOrmProjectStakeholderRepository extends Repository<ProjectStakeholder> {
	constructor(@InjectRepository(ProjectStakeholder) readonly repository: Repository<ProjectStakeholder>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
