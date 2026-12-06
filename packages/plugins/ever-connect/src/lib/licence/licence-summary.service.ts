import { ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EverOperatorCandidate, EverOperatorService } from '@gauzy/plugin-ever-instance';
import { parseServes } from '../ever-connect-config';
import { EVER_CONNECT_ENV } from '../ever-connect.constants';
import { EverConnectLicenceMembers } from './licence-members';
import {
	buildLicenceSummary,
	EVER_CONNECT_LICENCE_SOURCE,
	isEverOperated,
	LicenceConnection,
	LicenceSource,
	LicenceSummary
} from './licence-summary';

/** The signed-in user as the authentication guard attached it to the request. */
export interface LicenceSummaryUser extends EverOperatorCandidate {
	tenantId?: string | null;
	role?: string | { name?: string } | null;
}

const roleNameOf = (user: LicenceSummaryUser | null | undefined): string | null => {
	const role = user?.role;
	return typeof role === 'string' ? role : (role?.name ?? null);
};

/**
 * Builds the licence summary of the caller's tenant: a count of its active members, what the stored
 * document of the connection covers (when there is a connection), and the one suggestion that follows.
 *
 * It reads the database only. It sends no request, writes nothing, and nothing else reads its answer:
 * no route, guard or service refuses, holds or limits anything because of it.
 */
@Injectable()
export class EverConnectLicenceSummaryService {
	private readonly logger = new Logger('EverConnect');
	private readonly env: Record<string, string | undefined>;

	constructor(
		private readonly members: EverConnectLicenceMembers,
		private readonly operator: EverOperatorService,
		@Optional() @Inject(EVER_CONNECT_LICENCE_SOURCE) private readonly source?: LicenceSource | null,
		@Optional() @Inject(EVER_CONNECT_ENV) env?: Record<string, string | undefined>
	) {
		this.env = env ?? process.env;
	}

	/** The product whose licences the "See licences" link shows: Ever Teams only where this API serves nothing else. */
	private product(): 'gauzy' | 'teams' {
		const serves = parseServes(this.env['EVER_STATS_SERVES']);
		return serves.length === 1 && serves[0] === 'teams' ? 'teams' : 'gauzy';
	}

	/**
	 * The summary for `user` (an owner or administrator: the route's guards checked the role).
	 * `hosts`: the `Host`, `X-Forwarded-Host` and `Origin` of the request, read only to recognise an
	 * installation Ever operates.
	 *
	 * - Where Ever operates the installation: `state: 'cloud'`, and nothing is counted or read.
	 * - On an installation with one tenant: every owner and administrator of it gets the summary.
	 * - On an installation with several tenants the licence is the installation's, not a tenant's: only
	 *   the operator of the installation gets it (404 for everyone else, as the operator routes answer).
	 */
	async summary(
		user: LicenceSummaryUser | null | undefined,
		hosts: ReadonlyArray<string | null | undefined> = []
	): Promise<LicenceSummary> {
		const product = this.product();
		if (isEverOperated(this.env, hosts)) {
			return buildLicenceSummary({
				cloud: true,
				connectAvailable: false,
				product,
				members: null,
				connection: null
			});
		}
		if (!user?.id || !user.tenantId) {
			throw new ForbiddenException();
		}
		if ((await this.operator.countTenants()) > 1 && !(await this.operator.isOperator(user, roleNameOf(user)))) {
			throw new NotFoundException();
		}
		const members = await this.members.count(String(user.tenantId));
		const { connection, unreadable } = await this.connection();
		const summary = buildLicenceSummary({
			cloud: false,
			connectAvailable: connection !== null,
			product,
			members,
			connection
		});
		// A connection that could not be read may hold a licence: nothing is suggested from a guess.
		return unreadable ? { ...summary, notice: null } : summary;
	}

	/**
	 * The connection, or `null` where the connection module is not loaded or is switched off. A stored
	 * connection that cannot be read (its tables are missing), or whose stored document cannot be read
	 * (the secret that protects it changed: the source marks it `unreadable`), reads as "not connected"
	 * and is marked `unreadable`: the summary still answers, it claims neither a licence it could not
	 * read nor that there is none, and it suggests nothing.
	 */
	private async connection(): Promise<{ connection: LicenceConnection | null; unreadable: boolean }> {
		if (!this.source) {
			return { connection: null, unreadable: false };
		}
		const unread = { connection: { connected: false, handle: null, document: null }, unreadable: true };
		try {
			const connection = await this.source.read();
			if (connection?.unreadable) {
				this.logger.debug('The stored entitlement document could not be read for the licence summary.');
				return unread;
			}
			return { connection, unreadable: false };
		} catch {
			this.logger.debug('The Ever Platform connection could not be read for the licence summary.');
			return unread;
		}
	}
}
