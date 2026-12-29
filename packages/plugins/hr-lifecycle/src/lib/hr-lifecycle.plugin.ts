import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { HR_LIFECYCLE_MIGRATIONS } from './database/hr-lifecycle-migrations';
import { HR_LIFECYCLE_ENTITIES } from './entities';
import { HR_LIFECYCLE_FEATURE_CONTRIBUTIONS } from './hr-lifecycle.features';
import { HrLifecycleModule } from './hr-lifecycle.module';
import { HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS } from './hr-lifecycle.permissions';
import { HR_LIFECYCLE_SETTING_CONTRIBUTIONS } from './hr-lifecycle.settings';

/**
 * HR records and the employee lifecycle: branches, HR profiles, personal data, groups, approvers and skills, and the
 * dated events, onboarding, separation, documents and organization chart built on them.
 *
 * Every installation loads it with `FEATURE_HR_LIFECYCLE` off. The core employee, department, position and level
 * records, their routes and their pages stay as they are: other features read HR facts only through the ports of the
 * contracts, and nothing changes for a tenant until the feature is switched on.
 */
@Plugin({
	imports: [HrLifecycleModule],
	// Arrays, not factories: the platform resolves a factory for migrations but not for entities.
	entities: [...HR_LIFECYCLE_ENTITIES],
	migrations: HR_LIFECYCLE_MIGRATIONS,
	permissions: HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS,
	features: HR_LIFECYCLE_FEATURE_CONTRIBUTIONS,
	settings: HR_LIFECYCLE_SETTING_CONTRIBUTIONS
})
export class HrLifecyclePlugin {}
