import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { EverConnectLicenceModule } from './licence-summary.module';

/**
 * The licence summary (`GET /api/ever-connect/licence-summary`): what the web apps read to show owners and
 * administrators of a self-hosted installation its connection, its licence and its members, and to suggest
 * connecting to Ever Platform. An installation works in full with no account, licence or connection.
 *
 * Always loaded, unlike `EverConnectPlugin` (which needs `EVER_CONNECT_ENABLED=true`): an installation
 * that never switched the connection on is exactly the one the suggestion is for. It adds one read-only
 * route and nothing else: no table, no timer, no request to anywhere.
 */
@Plugin({
	imports: [EverConnectLicenceModule]
})
export class EverConnectLicencePlugin {}
