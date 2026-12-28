import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { CUSTOM_FIELDS_FEATURE_CONTRIBUTIONS } from './custom-fields.features';
import { CustomFieldsModule } from './custom-fields.module';
import { CUSTOM_FIELDS_PERMISSION_CONTRIBUTIONS } from './custom-fields.permissions';
import { CUSTOM_FIELDS_MIGRATIONS } from './database/custom-fields-migrations';

/**
 * Custom fields and forms: fields an administrator adds to any registered record type, the rules, layouts and actions
 * of their forms, and record types a tenant creates.
 *
 * Loaded only where `GAUZY_CUSTOM_FIELDS_ENABLED` is exactly `true`, and then with `FEATURE_CUSTOM_FIELDS` off for
 * every tenant: nothing changes for a tenant until the feature is switched on.
 */
@Plugin({
	imports: [CustomFieldsModule],
	migrations: CUSTOM_FIELDS_MIGRATIONS,
	permissions: CUSTOM_FIELDS_PERMISSION_CONTRIBUTIONS,
	features: CUSTOM_FIELDS_FEATURE_CONTRIBUTIONS
})
export class CustomFieldsPlugin {}
