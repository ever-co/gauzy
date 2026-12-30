import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { SHIFTS_MIGRATIONS } from './database/shifts-migrations';
import { SHIFTS_FEATURE_CONTRIBUTIONS } from './shifts.features';
import { ShiftsModule } from './shifts.module';
import { SHIFTS_PERMISSION_CONTRIBUTIONS } from './shifts.permissions';
import { SHIFTS_SETTING_CONTRIBUTIONS } from './shifts.settings';

/**
 * Shifts: templates and patterns, assignments and the roster, requests, open shifts and trades, working-time rules,
 * coverage targets, demand and proposed rosters.
 *
 * Every installation loads it with `FEATURE_SHIFTS` off. Availability slots and weekly availability stay as they are:
 * the plugin reads them and never changes them, attendance reads the shifts through a port of the contracts, and
 * nothing changes for a tenant until the feature is switched on.
 */
@Plugin({
	imports: [ShiftsModule],
	migrations: SHIFTS_MIGRATIONS,
	permissions: SHIFTS_PERMISSION_CONTRIBUTIONS,
	features: SHIFTS_FEATURE_CONTRIBUTIONS,
	settings: SHIFTS_SETTING_CONTRIBUTIONS
})
export class ShiftsPlugin {}
