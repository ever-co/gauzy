import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { IUser, RolesEnum } from '@gauzy/contracts';
import { holdsProvenAddress } from '@gauzy/core';
import { EVER_INSTANCE_ENV, EverInstanceService } from './ever-instance.service';
import { parseInstallSource } from './install-source';
import { boolLiteral, dialectOf, placeholder, quote, runSql, SqlDialect, toBool, toNumber } from './sql';

/** The parts of a signed-in user the operator check reads. */
export interface EverOperatorCandidate {
	id?: string | null;
	email?: string | null;
	/**
	 * Set on the request user by `JwtStrategy` when the request is authenticated by a third-party OAuth-app token
	 * (`@gauzy/core`'s `auth/oauth-app-scope.ts`): such a token is never the operator.
	 */
	oauthApp?: unknown;
}

/** A user as the operator check reads it from the database. */
interface StoredUser {
	id: string;
	tenantId: string | null;
	email: string | null;
	emailVerified: boolean;
	usable: boolean;
	superAdmin: boolean;
}

/**
 * Who operates this installation.
 *
 * In Gauzy a super admin is an administrator of one tenant, anyone can register a tenant, and an
 * e-mail address is neither unique, nor proven at registration, nor proven again when a user changes
 * it. So neither "super admin" nor "has this address" identifies the person who runs the server. The
 * operator is a super admin (now, in the database: not deleted, active, not archived) who is also:
 *
 * - listed by user id in `EVER_OPERATOR_USER_IDS` (comma separated); or
 * - listed by address in `EVER_OPERATOR_EMAILS` (comma separated, case-insensitive), where an address
 *   names one account only: the account of the installation's first tenant (the one created at
 *   setup) that holds it, when it is the only account of that tenant holding it (deleted ones
 *   included) and has confirmed an address. An account of any other tenant, whenever it registered or
 *   changed its address, is never the operator; or
 * - when neither list is set and the installation has exactly one tenant: that tenant's first super
 *   admin, pinned in `ever_instance.operatorUserId` (and pinned again when the pinned user is deleted,
 *   deactivated or no longer a super admin).
 *
 * With more than one tenant and no list, nobody is the operator. On Ever's own cloud
 * (`EVER_INSTALL_SOURCE=cloud`) nobody is, whatever the lists say.
 */
@Injectable()
export class EverOperatorService {
	private readonly env: Record<string, string | undefined>;

	constructor(
		private readonly dataSource: DataSource,
		private readonly instance: EverInstanceService,
		@Optional() @Inject(EVER_INSTANCE_ENV) env?: Record<string, string | undefined>
	) {
		this.env = env ?? process.env;
	}

	private list(name: string): string[] | null {
		const list = (this.env[name] ?? '')
			.split(',')
			.map((value) => value.trim().toLowerCase())
			.filter((value) => value.length > 0);
		return list.length ? list : null;
	}

	/** The addresses of `EVER_OPERATOR_EMAILS`, lower-cased, or `null` when it is unset or empty. */
	operatorEmails(): string[] | null {
		return this.list('EVER_OPERATOR_EMAILS');
	}

	/** The user ids of `EVER_OPERATOR_USER_IDS`, lower-cased, or `null` when it is unset or empty. */
	operatorUserIds(): string[] | null {
		return this.list('EVER_OPERATOR_USER_IDS');
	}

	/** Whether an operator list (by user id or by address) is set. */
	private listed(): boolean {
		return this.operatorUserIds() !== null || this.operatorEmails() !== null;
	}

	/** Whether `user`, holding the role `roleName` right now, is the operator of this installation. */
	async isOperator(user: EverOperatorCandidate | null | undefined, roleName: string | null | undefined): Promise<boolean> {
		if (!user?.id || roleName !== RolesEnum.SUPER_ADMIN) {
			return false;
		}
		// A third-party app acting for the operator is not the operator: role-gated access is never reached through an
		// OAuth-app token (owner decision Q12, 2026-10-24).
		if (user.oauthApp) {
			return false;
		}
		if (parseInstallSource(this.env) === 'cloud') {
			return false;
		}
		const stored = await this.readUser(String(user.id));
		if (!stored || !stored.usable || !stored.superAdmin) {
			return false;
		}
		const ids = this.operatorUserIds();
		const emails = this.operatorEmails();
		if (ids || emails) {
			if (ids?.includes(stored.id.toLowerCase())) {
				return true;
			}
			return emails !== null && (await this.designatedByEmail(stored, emails));
		}
		if ((await this.countTenants()) !== 1) {
			return false;
		}
		return (await this.currentPinnedOperator()) === stored.id;
	}

	/**
	 * Whether `user`, holding the role `roleName` right now, is a super admin (now, in the database: not
	 * deleted, active, not archived) whose user id is one of `userIds`. Never by e-mail address, never the
	 * first super admin by default, never through a third-party app's token, and nobody when `userIds` is
	 * empty. A building block for a module that names its operators by id on an installation where
	 * {@link isOperator} names nobody (Ever's own cloud); it does not read `EVER_INSTALL_SOURCE` itself.
	 */
	async isListedSuperAdmin(
		user: EverOperatorCandidate | null | undefined,
		roleName: string | null | undefined,
		userIds: ReadonlyArray<string>
	): Promise<boolean> {
		if (!user?.id || roleName !== RolesEnum.SUPER_ADMIN || user.oauthApp) {
			return false;
		}
		const ids = userIds.map((id) => id.trim().toLowerCase()).filter((id) => id.length > 0);
		if (!ids.includes(String(user.id).toLowerCase())) {
			return false;
		}
		const stored = await this.readUser(String(user.id));
		return !!stored && stored.usable && stored.superAdmin && ids.includes(stored.id.toLowerCase());
	}

	/**
	 * A listed address names the account of the installation's first tenant that holds it: only when
	 * the caller is in that tenant, is the only account of it holding the address, and has confirmed an
	 * address. Nobody else can become the first tenant (it is the oldest one, deleted included), so no
	 * registration and no change of address in another tenant can claim the operator.
	 */
	private async designatedByEmail(stored: StoredUser, emails: string[]): Promise<boolean> {
		const address = stored.email?.trim().toLowerCase();
		if (!address || !emails.includes(address) || !stored.emailVerified || !stored.tenantId) {
			return false;
		}
		const d = dialectOf(this.dataSource);
		const q = (name: string) => quote(d, name);
		const first = await runSql<{ id: unknown }>(
			this.dataSource,
			`SELECT ${q('id')} AS ${q('id')} FROM ${q('tenant')} ORDER BY ${q('createdAt')} ASC, ${q('id')} ASC LIMIT 1`
		);
		if (first.rows[0]?.id === undefined || String(first.rows[0].id) !== stored.tenantId) {
			return false;
		}
		const holders = await runSql<{ n: unknown }>(
			this.dataSource,
			`SELECT COUNT(*) AS ${q('n')} FROM ${q('user')} WHERE ${q('tenantId')} = ${placeholder(d, 1)} AND LOWER(${q('email')}) = ${placeholder(d, 2)}`,
			[stored.tenantId, address]
		);
		return toNumber(holders.rows[0]?.n) === 1;
	}

	/**
	 * The pinned operator of a single-tenant installation. A pinned user who can no longer be the
	 * operator (deleted, deactivated, archived or no longer a super admin) is replaced by the first
	 * super admin who can.
	 */
	private async currentPinnedOperator(): Promise<string | null> {
		const pinned = (await this.instance.get())?.operatorUserId ?? null;
		if (!pinned) {
			return this.pinFirstSuperAdmin();
		}
		const user = await this.readUser(pinned);
		if (user?.usable && user.superAdmin) {
			return pinned;
		}
		return this.instance.repinOperator(pinned, await this.firstSuperAdmin());
	}

	/**
	 * On an installation with one tenant and no operator list, pins its first super admin as the
	 * operator (once). Returns the pinned operator, or `null` when there is none to pin.
	 */
	async pinFirstSuperAdmin(): Promise<string | null> {
		if (this.listed() || parseInstallSource(this.env) === 'cloud' || (await this.countTenants()) !== 1) {
			return (await this.instance.get())?.operatorUserId ?? null;
		}
		const first = await this.firstSuperAdmin();
		if (!first) {
			return null;
		}
		return this.instance.pinOperator(first);
	}

	/** The earliest-created super admin who is not deleted, active and not archived. */
	private async firstSuperAdmin(): Promise<string | null> {
		const d = dialectOf(this.dataSource);
		const q = (name: string) => quote(d, name);
		const { rows } = await runSql<{ id: string }>(
			this.dataSource,
			`SELECT u.${q('id')} AS ${q('id')} FROM ${q('user')} u INNER JOIN ${q('role')} r ON r.${q('id')} = u.${q('roleId')} ` +
				`WHERE r.${q('name')} = '${RolesEnum.SUPER_ADMIN}' AND ${this.usableUser(d, 'u')} ` +
				`ORDER BY u.${q('createdAt')} ASC, u.${q('id')} ASC LIMIT 1`
		);
		return rows[0]?.id ? String(rows[0].id) : null;
	}

	/** Not deleted, not deactivated, not archived (a missing flag counts as the default). */
	private usableUser(d: SqlDialect, alias: string): string {
		const c = (name: string) => `${alias}.${quote(d, name)}`;
		return (
			`${c('deletedAt')} IS NULL AND (${c('isActive')} IS NULL OR ${c('isActive')} = ${boolLiteral(d, true)}) ` +
			`AND (${c('isArchived')} IS NULL OR ${c('isArchived')} = ${boolLiteral(d, false)})`
		);
	}

	/** The user `id` as the database holds it now, or `null` when there is no such user. */
	private async readUser(id: string): Promise<StoredUser | null> {
		const d = dialectOf(this.dataSource);
		const q = (name: string) => quote(d, name);
		const { rows } = await runSql<Record<string, unknown>>(
			this.dataSource,
			`SELECT u.${q('id')} AS ${q('id')}, u.${q('tenantId')} AS ${q('tenantId')}, u.${q('email')} AS ${q('email')}, u.${q('emailVerifiedAt')} AS ${q('emailVerifiedAt')}, u.${q('emailToken')} AS ${q('emailToken')}, ` +
				`CASE WHEN ${this.usableUser(d, 'u')} THEN 1 ELSE 0 END AS ${q('usable')}, r.${q('name')} AS ${q('roleName')} ` +
				`FROM ${q('user')} u LEFT JOIN ${q('role')} r ON r.${q('id')} = u.${q('roleId')} WHERE u.${q('id')} = ${placeholder(d, 1)}`,
			[id]
		);
		const row = rows[0];
		if (!row) {
			return null;
		}
		return {
			id: String(row['id']),
			tenantId: row['tenantId'] ? String(row['tenantId']) : null,
			email: typeof row['email'] === 'string' ? row['email'] : null,
			emailVerified: holdsProvenAddress(row as Pick<IUser, 'emailVerifiedAt' | 'emailToken'>),
			usable: toBool(row['usable']),
			superAdmin: row['roleName'] === RolesEnum.SUPER_ADMIN
		};
	}

	/** The number of tenants (not counting deleted ones). */
	async countTenants(): Promise<number> {
		const d = dialectOf(this.dataSource);
		const { rows } = await runSql<{ n: unknown }>(
			this.dataSource,
			`SELECT COUNT(*) AS ${quote(d, 'n')} FROM ${quote(d, 'tenant')} WHERE ${quote(d, 'deletedAt')} IS NULL`
		);
		return toNumber(rows[0]?.n) ?? 0;
	}
}
