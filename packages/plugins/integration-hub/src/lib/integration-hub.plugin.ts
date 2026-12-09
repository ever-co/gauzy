import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { INTEGRATION_HUB_MIGRATIONS } from './database/integration-hub-migrations';
import { INTEGRATION_HUB_FEATURE_CONTRIBUTIONS } from './integration-hub.features';
import { IntegrationHubModule } from './integration-hub.module';
import { INTEGRATION_HUB_PERMISSION_CONTRIBUTIONS } from './integration-hub.permissions';
import { INTEGRATION_HUB_SETTING_CONTRIBUTIONS } from './integration-hub.settings';

/**
 * The integration hub: the event and API catalogues, screens and depth on the core webhook engine, inbound
 * endpoints, the call log, outside sign-in applications and connected accounts, the connector catalogue, storage
 * targets, tenant API limits and health.
 *
 * Loaded only where `GAUZY_INTEGRATION_HUB_ENABLED` is exactly `true`, and then with `FEATURE_INTEGRATION_HUB` off
 * for every tenant. The core webhook engine, the integration records, the existing integration plugins and their
 * routes stay as they are: nothing changes for a tenant until the feature is switched on.
 */
@Plugin({
	imports: [IntegrationHubModule],
	migrations: INTEGRATION_HUB_MIGRATIONS,
	permissions: INTEGRATION_HUB_PERMISSION_CONTRIBUTIONS,
	features: INTEGRATION_HUB_FEATURE_CONTRIBUTIONS,
	settings: INTEGRATION_HUB_SETTING_CONTRIBUTIONS
})
export class IntegrationHubPlugin {}
