import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectBudget } from '../project-budget.entity';

@Injectable()
export class TypeOrmProjectBudgetRepository extends Repository<ProjectBudget> {
	constructor(@InjectRepository(ProjectBudget) readonly repository: Repository<ProjectBudget>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
