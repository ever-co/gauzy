import { MikroOrmProjectBudgetLineRepository } from './budgets/repository/mikro-orm-project-budget-line.repository';
import { MikroOrmProjectBudgetVersionRepository } from './budgets/repository/mikro-orm-project-budget-version.repository';
import { MikroOrmProjectBudgetRepository } from './budgets/repository/mikro-orm-project-budget.repository';
import { TypeOrmProjectBudgetLineRepository } from './budgets/repository/type-orm-project-budget-line.repository';
import { TypeOrmProjectBudgetVersionRepository } from './budgets/repository/type-orm-project-budget-version.repository';
import { TypeOrmProjectBudgetRepository } from './budgets/repository/type-orm-project-budget.repository';
import { MikroOrmTimeLogCostRepository } from './costing/repository/mikro-orm-time-log-cost.repository';
import { TypeOrmTimeLogCostRepository } from './costing/repository/type-orm-time-log-cost.repository';
import { MikroOrmProjectProfileRepository } from './profiles/repository/mikro-orm-project-profile.repository';
import { MikroOrmProjectSalesOrderLinkRepository } from './profiles/repository/mikro-orm-project-sales-order-link.repository';
import { TypeOrmProjectProfileRepository } from './profiles/repository/type-orm-project-profile.repository';
import { TypeOrmProjectSalesOrderLinkRepository } from './profiles/repository/type-orm-project-sales-order-link.repository';
import { MikroOrmProjectTypeRepository } from './project-types/repository/mikro-orm-project-type.repository';
import { TypeOrmProjectTypeRepository } from './project-types/repository/type-orm-project-type.repository';
import { MikroOrmRateCardRepository } from './rate-cards/repository/mikro-orm-rate-card.repository';
import { TypeOrmRateCardRepository } from './rate-cards/repository/type-orm-rate-card.repository';
import { MikroOrmProjectStakeholderRepository } from './stakeholders/repository/mikro-orm-project-stakeholder.repository';
import { TypeOrmProjectStakeholderRepository } from './stakeholders/repository/type-orm-project-stakeholder.repository';
import { MikroOrmTimesheetPortionRepository } from './timesheets/repository/mikro-orm-timesheet-portion.repository';
import { TypeOrmTimesheetPortionRepository } from './timesheets/repository/type-orm-timesheet-portion.repository';
import { MikroOrmWorkActivityTypeRepository } from './work-activity-types/repository/mikro-orm-work-activity-type.repository';
import { TypeOrmWorkActivityTypeRepository } from './work-activity-types/repository/type-orm-work-activity-type.repository';

/** The TypeORM and the MikroORM repository of each entity of the plugin. */
export const PROJECT_COSTING_REPOSITORIES = [
	TypeOrmProjectTypeRepository,
	MikroOrmProjectTypeRepository,
	TypeOrmWorkActivityTypeRepository,
	MikroOrmWorkActivityTypeRepository,
	TypeOrmProjectProfileRepository,
	MikroOrmProjectProfileRepository,
	TypeOrmProjectSalesOrderLinkRepository,
	MikroOrmProjectSalesOrderLinkRepository,
	TypeOrmProjectStakeholderRepository,
	MikroOrmProjectStakeholderRepository,
	TypeOrmRateCardRepository,
	MikroOrmRateCardRepository,
	TypeOrmTimeLogCostRepository,
	MikroOrmTimeLogCostRepository,
	TypeOrmTimesheetPortionRepository,
	MikroOrmTimesheetPortionRepository,
	TypeOrmProjectBudgetRepository,
	MikroOrmProjectBudgetRepository,
	TypeOrmProjectBudgetVersionRepository,
	MikroOrmProjectBudgetVersionRepository,
	TypeOrmProjectBudgetLineRepository,
	MikroOrmProjectBudgetLineRepository
];
