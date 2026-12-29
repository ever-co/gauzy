import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { TIME_OFF_POLICIES_MIGRATIONS } from './database/time-off-policies-migrations';
import { TIME_OFF_POLICIES_ENTITIES } from './time-off-policies-entities';
import { TIME_OFF_POLICIES_FEATURE_CONTRIBUTIONS } from './time-off-policies.features';
import { TimeOffPoliciesModule } from './time-off-policies.module';
import { TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS } from './time-off-policies.permissions';
import { TIME_OFF_POLICIES_SETTING_CONTRIBUTIONS } from './time-off-policies.settings';

/**
 * Time-off policies: the ledger of the leave balances, dated policy assignments and the rules that create them, the
 * accrual schedule, and the counting of days, half days and hours on holiday calendars.
 *
 * Every installation loads it with `FEATURE_TIME_OFF_POLICIES` off. The core time-off policies, requests, balances and
 * official holidays, their routes and their pages stay as they are, and nothing changes for a tenant until the feature
 * is switched on.
 */
@Plugin({
	imports: [TimeOffPoliciesModule],
	// An array, not a factory: the platform resolves a factory for migrations but not for entities.
	entities: TIME_OFF_POLICIES_ENTITIES,
	migrations: TIME_OFF_POLICIES_MIGRATIONS,
	permissions: TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS,
	features: TIME_OFF_POLICIES_FEATURE_CONTRIBUTIONS,
	settings: TIME_OFF_POLICIES_SETTING_CONTRIBUTIONS
})
export class TimeOffPoliciesPlugin {}
