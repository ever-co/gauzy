import { ProjectBudgetLine } from './budgets/project-budget-line.entity';
import { ProjectBudgetVersion } from './budgets/project-budget-version.entity';
import { ProjectBudget } from './budgets/project-budget.entity';
import { TimeLogCost } from './costing/time-log-cost.entity';
import { ProjectProfile } from './profiles/project-profile.entity';
import { ProjectSalesOrderLink } from './profiles/project-sales-order-link.entity';
import { ProjectType } from './project-types/project-type.entity';
import { RateCard } from './rate-cards/rate-card.entity';
import { ProjectStakeholder } from './stakeholders/project-stakeholder.entity';
import { TimesheetPortion } from './timesheets/timesheet-portion.entity';
import { WorkActivityType } from './work-activity-types/work-activity-type.entity';

/**
 * The entities of the plugin, a referenced one before the ones that name it: a tenant import writes their rows in
 * this order, and finds the row a reference names only when it was written before.
 */
export const PROJECT_COSTING_ENTITIES = [
	ProjectType,
	WorkActivityType,
	ProjectProfile,
	ProjectSalesOrderLink,
	ProjectStakeholder,
	RateCard,
	TimeLogCost,
	TimesheetPortion,
	ProjectBudget,
	ProjectBudgetVersion,
	ProjectBudgetLine
];
