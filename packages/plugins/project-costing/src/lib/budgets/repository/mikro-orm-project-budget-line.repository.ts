import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { ProjectBudgetLine } from '../project-budget-line.entity';

export class MikroOrmProjectBudgetLineRepository extends MikroOrmBaseEntityRepository<ProjectBudgetLine> {}
