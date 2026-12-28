import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { PROJECT_COSTING_MIGRATIONS } from './database/project-costing-migrations';
import { PROJECT_COSTING_ENTITIES } from './project-costing-entities';
import { PROJECT_COSTING_FEATURE_CONTRIBUTIONS } from './project-costing.features';
import { ProjectCostingModule } from './project-costing.module';
import { PROJECT_COSTING_PERMISSION_CONTRIBUTIONS } from './project-costing.permissions';
import { PROJECT_COSTING_SETTING_CONTRIBUTIONS } from './project-costing.settings';

/**
 * Project costing and billing: project types and profiles, activity types, dated rate cards, the cost of each time
 * log, timesheet approval by project, versioned project budgets and billing plans, beside the existing projects,
 * tasks, timer and timesheets.
 *
 * Loaded only where `GAUZY_PROJECT_COSTING_ENABLED` is exactly `true`, and then with `FEATURE_PROJECT_COSTING` off for
 * every tenant. The core project, task, timer, timesheet and invoice code stays as it is: nothing changes for a tenant
 * until the feature is switched on.
 */
@Plugin({
	imports: [ProjectCostingModule],
	entities: PROJECT_COSTING_ENTITIES,
	migrations: PROJECT_COSTING_MIGRATIONS,
	permissions: PROJECT_COSTING_PERMISSION_CONTRIBUTIONS,
	features: PROJECT_COSTING_FEATURE_CONTRIBUTIONS,
	settings: PROJECT_COSTING_SETTING_CONTRIBUTIONS
})
export class ProjectCostingPlugin {}
