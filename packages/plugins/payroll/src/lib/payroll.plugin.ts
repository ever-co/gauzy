import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { PAYROLL_MIGRATIONS } from './database/payroll-migrations';
import { PAYROLL_FEATURE_CONTRIBUTIONS } from './payroll.features';
import { PayrollModule } from './payroll.module';
import { PAYROLL_PERMISSION_CONTRIBUTIONS } from './payroll.permissions';
import { PAYROLL_SETTING_CONTRIBUTIONS } from './payroll.settings';

/**
 * Payroll: the feature toggle, the permissions and the organization settings of payroll setup and processing.
 *
 * Every installation loads it with `FEATURE_PAYROLL` off. The payroll run register of the core, its routes, its
 * GraphQL fields and its statistics stay as they are, for a tenant with the feature on as well: the plugin adds to
 * them and never replaces them.
 */
@Plugin({
	imports: [PayrollModule],
	migrations: PAYROLL_MIGRATIONS,
	permissions: PAYROLL_PERMISSION_CONTRIBUTIONS,
	features: PAYROLL_FEATURE_CONTRIBUTIONS,
	settings: PAYROLL_SETTING_CONTRIBUTIONS
})
export class PayrollPlugin {}
