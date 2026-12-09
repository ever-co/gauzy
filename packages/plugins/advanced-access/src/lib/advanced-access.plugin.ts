import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { ADVANCED_ACCESS_MIGRATIONS } from './database/advanced-access-migrations';
import { ADVANCED_ACCESS_FEATURE_CONTRIBUTIONS } from './advanced-access.features';
import { AdvancedAccessModule } from './advanced-access.module';
import { ADVANCED_ACCESS_PERMISSION_CONTRIBUTIONS } from './advanced-access.permissions';
import { ADVANCED_ACCESS_SETTING_CONTRIBUTIONS } from './advanced-access.settings';

/**
 * Advanced access control: role bundles and access profiles on top of the existing roles, field and record rules,
 * sharing, user types, sign-in and credential policies, elevation, impersonation, the audit trail and personal data
 * requests with retention.
 *
 * Loaded only where `GAUZY_ADVANCED_ACCESS_ENABLED` is exactly `true`, and then with `FEATURE_ADVANCED_ACCESS` off
 * for every tenant. The core roles, permissions, sign-in and credentials stay as they are: nothing changes for a
 * tenant until the feature is switched on.
 */
@Plugin({
	imports: [AdvancedAccessModule],
	migrations: ADVANCED_ACCESS_MIGRATIONS,
	permissions: ADVANCED_ACCESS_PERMISSION_CONTRIBUTIONS,
	features: ADVANCED_ACCESS_FEATURE_CONTRIBUTIONS,
	settings: ADVANCED_ACCESS_SETTING_CONTRIBUTIONS
})
export class AdvancedAccessPlugin {}
