import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectBudgetVersion } from '../project-budget-version.entity';

@Injectable()
export class TypeOrmProjectBudgetVersionRepository extends Repository<ProjectBudgetVersion> {
	constructor(@InjectRepository(ProjectBudgetVersion) readonly repository: Repository<ProjectBudgetVersion>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
