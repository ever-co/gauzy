import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { ProjectBudget } from '../project-budget.entity';

export class MikroOrmProjectBudgetRepository extends MikroOrmBaseEntityRepository<ProjectBudget> {}
