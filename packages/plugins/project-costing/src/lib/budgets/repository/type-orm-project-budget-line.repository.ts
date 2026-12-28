import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProjectBudgetLine } from '../project-budget-line.entity';

@Injectable()
export class TypeOrmProjectBudgetLineRepository extends Repository<ProjectBudgetLine> {
	constructor(@InjectRepository(ProjectBudgetLine) readonly repository: Repository<ProjectBudgetLine>) {
		super(repository.target, repository.manager, repository.queryRunner);
	}
}
