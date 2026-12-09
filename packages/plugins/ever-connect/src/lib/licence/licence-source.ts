import { Inject, Injectable, Optional } from '@nestjs/common';
import { isEverConnectEnabled } from '../ever-connect-enabled';
import { EverConnectEntitlementService } from '../ever-connect-entitlement.service';
import { EVER_CONNECT_ENV } from '../ever-connect.constants';
import type { LicenceConnection, LicenceSource } from './licence-summary';

/**
 * The connection module's side of the licence summary: the stored connection and what its verified
 * document says, read from the database. It exists only where the connection module is loaded
 * (`EVER_CONNECT_ENABLED=true`); the summary asks for it optionally and answers `not_connected` without it.
 */
@Injectable()
export class EverConnectLicenceSource implements LicenceSource {
	private readonly env: Record<string, string | undefined>;

	constructor(
		private readonly entitlements: EverConnectEntitlementService,
		@Optional() @Inject(EVER_CONNECT_ENV) env?: Record<string, string | undefined>
	) {
		this.env = env ?? process.env;
	}

	/** `null` once `EVER_CONNECT_ENABLED` is no longer `true` (read again here); never a request. */
	async read(): Promise<LicenceConnection | null> {
		if (!isEverConnectEnabled(this.env)) {
			return null;
		}
		return this.entitlements.instanceLicence();
	}
}
