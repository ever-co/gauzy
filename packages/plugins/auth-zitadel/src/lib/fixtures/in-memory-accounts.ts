/**
 * Test-only in-memory stand-ins for the plugin's data access and Gauzy's authentication service.
 * Excluded from the library build.
 */
import { randomUUID } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { IUserSigninWorkspaceResponse } from '@gauzy/contracts';
import { User } from '@gauzy/core';
import { ZitadelAccount, ZitadelLinkMethod } from '../entities/zitadel-account.entity';
import { ZitadelOrganization } from '../entities/zitadel-organization.entity';
import { GauzyAuthPort, ZitadelRegistrationInput } from '../ports/gauzy-auth.port';
import { ZitadelIdentity } from '../services/zitadel-account.service';
import { RELEASE_HOLD_SCRIPT } from '../services/zitadel-store.service';
import { ZitadelSubscriptionCheck } from '../services/zitadel-subscription-gate.service';

export interface TestUser {
	id: string;
	email: string;
	tenantId: string | null;
	tenantName?: string;
	isActive?: boolean;
	isArchived?: boolean;
	emailVerifiedAt?: Date | null;
	emailToken?: string;
	hash?: string | null;
	social?: boolean;
	preferredLanguage?: string;
}

function toUser(row: TestUser): User {
	return new User({
		id: row.id,
		email: row.email,
		tenantId: row.tenantId,
		tenant: row.tenantId ? ({ id: row.tenantId, name: row.tenantName ?? `Tenant ${row.tenantId}` } as never) : null,
		isActive: row.isActive !== false,
		isArchived: row.isArchived === true,
		emailVerifiedAt: row.emailVerifiedAt ?? null,
		emailToken: row.emailToken,
		preferredLanguage: row.preferredLanguage
	});
}

/** The `ZitadelAccountService` API over arrays. */
export class InMemoryAccounts {
	readonly users: TestUser[] = [];
	readonly links: ZitadelAccount[] = [];
	readonly organizations: ZitadelOrganization[] = [];
	magicLoginEnabled = false;

	addUser(user: Partial<TestUser> & { email: string }): TestUser {
		const row: TestUser = {
			id: randomUUID(),
			tenantId: randomUUID(),
			emailVerifiedAt: new Date(),
			isActive: true,
			isArchived: false,
			...user
		};
		this.users.push(row);
		return row;
	}

	private active(): TestUser[] {
		return this.users.filter((user) => user.isActive !== false && user.isArchived !== true);
	}

	async findLinkedUsers(issuer: string, subject: string): Promise<User[]> {
		const ids = new Set(this.links.filter((link) => link.issuer === issuer && link.subject === subject).map((link) => link.userId));
		return this.active()
			.filter((user) => ids.has(user.id))
			.map(toUser);
	}

	async findVerifiedUsersByEmail(email: string): Promise<User[]> {
		return this.active()
			.filter((user) => user.email.toLowerCase() === String(email).toLowerCase() && !!user.emailVerifiedAt)
			.map(toUser);
	}

	async findSiblings(user: Pick<User, 'id' | 'email'>, identity: ZitadelIdentity): Promise<User[]> {
		const linked = new Set((await this.findLinkedUsers(identity.issuer, identity.subject)).map((row) => row.id));
		return (await this.findVerifiedUsersByEmail(user.email)).filter(
			(row) => row.id !== user.id && row.email === user.email && !linked.has(row.id)
		);
	}

	async findActiveUser(userId: string): Promise<User | null> {
		const row = this.active().find((user) => user.id === userId);
		return row ? toUser(row) : null;
	}

	async link(users: Array<Pick<User, 'id' | 'tenantId'>>, identity: ZitadelIdentity, method: ZitadelLinkMethod): Promise<string[]> {
		for (const user of users) {
			const exists = this.links.some(
				(link) => link.issuer === identity.issuer && link.subject === identity.subject && link.userId === user.id
			);
			if (!exists) {
				this.links.push(
					Object.assign(new ZitadelAccount(), {
						id: randomUUID(),
						issuer: identity.issuer,
						subject: identity.subject,
						userId: user.id,
						tenantId: user.tenantId ?? null,
						everPersonId: identity.everPersonId ?? null,
						emailAtLink: identity.email ?? null,
						linkMethod: method,
						linkedAt: new Date()
					})
				);
			}
		}
		return users.map((user) => user.id);
	}

	async listForUser(userId: string): Promise<ZitadelAccount[]> {
		return this.links.filter((link) => link.userId === userId);
	}

	async findOwnLink(id: string, userId: string): Promise<ZitadelAccount | null> {
		return this.links.find((link) => link.id === id && link.userId === userId) ?? null;
	}

	async removeLink(link: ZitadelAccount): Promise<void> {
		const index = this.links.findIndex((row) => row.id === link.id);
		if (index >= 0) {
			this.links.splice(index, 1);
		}
	}

	async touchLastLogin(identity: ZitadelIdentity, userIds: string[]): Promise<void> {
		for (const link of this.links) {
			if (link.issuer === identity.issuer && link.subject === identity.subject && userIds.includes(link.userId)) {
				link.lastLoginAt = new Date();
			}
		}
	}

	async syncTenant(): Promise<void> {
		return undefined;
	}

	async organizationLinks(tenantIds: string[]): Promise<ZitadelOrganization[]> {
		return this.organizations.filter((org) => tenantIds.includes(org.tenantId));
	}

	async hasOtherSignInMethod(userId: string): Promise<boolean> {
		const user = this.users.find((row) => row.id === userId);
		return !!user && (!!user.hash || (!!user.emailVerifiedAt && this.magicLoginEnabled) || !!user.social);
	}

	async markEmailVerified(userId: string): Promise<void> {
		const user = this.users.find((row) => row.id === userId);
		if (user && !user.emailVerifiedAt) {
			user.emailVerifiedAt = new Date();
		}
	}
}

/** Gauzy's e-mail code and register path, recorded instead of performed. */
export class FakeGauzyAuth implements GauzyAuthPort {
	readonly sentCodes: string[] = [];
	/** Everything each code request carried besides the address (the requesting app's branding). */
	readonly sentInputs: Array<Record<string, unknown>> = [];
	readonly registered: ZitadelRegistrationInput[] = [];
	/** The `includeTeams` flag of every code check. */
	readonly teamRequests: boolean[] = [];
	/** The code the fake accepts. */
	code = 'ABC123';
	/** Awaited at the start of the next code check / registration (to hold a test attempt in flight). */
	beforeCheck: (() => Promise<void>) | null = null;
	beforeRegister: (() => Promise<void>) | null = null;
	/** Like Gauzy, a code works only for the address it was sent to, only after it was sent, and once. */
	private readonly outstanding = new Set<string>();

	constructor(private readonly accounts: InMemoryAccounts) {}

	async sendWorkspaceSigninCode(input: { email: string } & Record<string, unknown>): Promise<void> {
		const { email, ...rest } = input;
		this.sentCodes.push(email);
		this.sentInputs.push(rest);
		this.outstanding.add(email);
	}

	async signinWorkspacesByMagicCode(payload: { email: string; code: string }, includeTeams: boolean): Promise<IUserSigninWorkspaceResponse> {
		const pause = this.beforeCheck;
		this.beforeCheck = null;
		await pause?.();
		this.teamRequests.push(includeTeams);
		if (!this.outstanding.has(payload.email) || payload.code !== this.code) {
			throw new UnauthorizedException();
		}
		this.outstanding.delete(payload.email);
		const users = this.accounts.users.filter((user) => user.email === payload.email && user.isActive !== false);
		return {
			workspaces: users.map((user) => ({
				token: 'gauzy-workspace-token',
				user: toUser(user),
				// Gauzy adds each workspace's teams when asked to (as `current_teams`).
				...(includeTeams ? { current_teams: [{ team_id: `team-of-${user.id}`, team_name: 'Team' }] } : {})
			})),
			confirmed_email: payload.email,
			show_popup: users.length > 1,
			total_workspaces: users.length
		};
	}

	async register(input: ZitadelRegistrationInput): Promise<{ id: string; tenantId: string | null }> {
		const pause = this.beforeRegister;
		this.beforeRegister = null;
		await pause?.();
		this.registered.push(input);
		// Gauzy's register path creates a user without a tenant; the tenant comes from onboarding.
		const user = this.accounts.addUser({ email: input.user.email, tenantId: null, emailVerifiedAt: null });
		return { id: user.id, tenantId: null };
	}
}

/**
 * A pause a test releases by hand: `wait` is awaited inside the code under test, `release` lets it go
 * on, `reached` resolves once the code under test is waiting.
 */
export function manualPause(): { wait: () => Promise<void>; release: () => void; reached: Promise<void> } {
	let release: () => void = () => undefined;
	let markReached: () => void = () => undefined;
	const gate = new Promise<void>((resolve) => (release = resolve));
	const reached = new Promise<void>((resolve) => (markReached = resolve));
	return {
		wait: () => {
			markReached();
			return gate;
		},
		release,
		reached
	};
}

/** The parts of a Redis client the store uses, in memory, honouring expiries. */
export class FakeRedis {
	private readonly data = new Map<string, { value: string; expiresAt: number | null }>();
	readonly calls: string[] = [];

	private entry(key: string) {
		const entry = this.data.get(key);
		if (entry && entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
			this.data.delete(key);
			return undefined;
		}
		return entry;
	}

	async get(key: string): Promise<string | null> {
		this.calls.push('get');
		return this.entry(key)?.value ?? null;
	}

	async set(key: string, value: string, options: { PX: number; NX?: true }): Promise<string | null> {
		this.calls.push(options.NX ? 'set-nx' : 'set');
		if (options.NX && this.entry(key)) {
			return null;
		}
		this.data.set(key, { value, expiresAt: Date.now() + options.PX });
		return 'OK';
	}

	async getDel(key: string): Promise<string | null> {
		this.calls.push('getDel');
		const value = this.entry(key)?.value ?? null;
		this.data.delete(key);
		return value;
	}

	async del(key: string): Promise<number> {
		this.calls.push('del');
		return this.data.delete(key) ? 1 : 0;
	}

	async exists(key: string): Promise<number> {
		this.calls.push('exists');
		return this.entry(key) ? 1 : 0;
	}

	async incr(key: string): Promise<number> {
		this.calls.push('incr');
		const entry = this.entry(key);
		const value = String(Number(entry?.value ?? '0') + 1);
		this.data.set(key, { value, expiresAt: entry?.expiresAt ?? null });
		return Number(value);
	}

	async pExpire(key: string, milliseconds: number): Promise<boolean> {
		this.calls.push('pExpire');
		const entry = this.entry(key);
		if (!entry) {
			return false;
		}
		entry.expiresAt = Date.now() + milliseconds;
		return true;
	}

	async pTTL(key: string): Promise<number> {
		this.calls.push('pTTL');
		const entry = this.entry(key);
		if (!entry) {
			return -2;
		}
		return entry.expiresAt === null ? -1 : Math.max(0, entry.expiresAt - Date.now());
	}

	/** `MULTI` ... `EXEC` with the commands the store queues, run one after the other. */
	multi() {
		const queued: Array<() => Promise<unknown>> = [];
		const chain = {
			incr: (key: string) => {
				queued.push(() => this.incr(key));
				return chain;
			},
			pTTL: (key: string) => {
				queued.push(() => this.pTTL(key));
				return chain;
			},
			exec: async () => {
				this.calls.push('multi');
				const results: unknown[] = [];
				for (const command of queued) {
					results.push(await command());
				}
				return results;
			}
		};
		return chain;
	}

	/** Runs the store's one script: delete a key only while it holds the given value. */
	async eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<number> {
		this.calls.push('eval');
		if (script !== RELEASE_HOLD_SCRIPT) {
			throw new Error('FakeRedis runs only the hold release script');
		}
		const [key] = options.keys;
		return this.entry(key)?.value === options.arguments[0] ? Number(this.data.delete(key)) : 0;
	}

	/** Test hook: drops the expiry of a key, as a replica stopping between counting and setting the expiry would leave it. */
	dropExpiry(match: (key: string) => boolean): void {
		for (const [key, entry] of this.data) {
			if (match(key)) {
				entry.expiresAt = null;
			}
		}
	}

	keys(): string[] {
		return [...this.data.keys()].filter((key) => this.entry(key));
	}
}

/** Gauzy's subscription gate, switchable per test. */
export class FakeSubscriptionGate {
	allowed = true;
	readonly checked: string[] = [];

	async check(email: string): Promise<ZitadelSubscriptionCheck> {
		this.checked.push(email);
		return this.allowed ? { allowed: true } : { allowed: false, checkoutUrl: 'https://checkout.example.test/checkout' };
	}
}

/** The platform cache, in memory, honouring TTLs. */
export class InMemoryCache {
	private readonly entries = new Map<string, { value: unknown; expiresAt: number }>();

	async get<T>(key: string): Promise<T | undefined> {
		const entry = this.entries.get(key);
		if (!entry || entry.expiresAt < Date.now()) {
			this.entries.delete(key);
			return undefined;
		}
		return entry.value as T;
	}

	async set<T>(key: string, value: T, ttl?: number): Promise<void> {
		this.entries.set(key, { value, expiresAt: Date.now() + (ttl ?? 60_000) });
	}

	async del(key: string): Promise<void> {
		this.entries.delete(key);
	}

	/** Test hook: expires everything. */
	expireAll(): void {
		for (const entry of this.entries.values()) {
			entry.expiresAt = 0;
		}
	}
}

/** A session record of {@link InMemorySessions}. */
export interface InMemorySessionRow {
	sid: string;
	userId: string;
	isActive?: boolean;
	createdAt?: Date;
	everRefreshTokenEncrypted?: string | null;
}

/** Whether a record matches a `where` of the refresh-token service (plain values, `Not(IsNull())`). */
function sessionMatches(row: InMemorySessionRow, where: Record<string, unknown>): boolean {
	return Object.entries(where).every(([key, expected]) => {
		const actual = (row as unknown as Record<string, unknown>)[key];
		const operator = expected as { type?: string; child?: { type?: string }; value?: { type?: string } } | null;
		if (operator && typeof operator === 'object' && operator.type === 'not') {
			const inner = operator.child ?? operator.value;
			if (inner?.type === 'isNull') {
				return actual !== null && actual !== undefined;
			}
			throw new Error('Operator not supported by the in-memory sessions');
		}
		return actual === expected;
	});
}

/** The session service API, in memory. */
export class InMemorySessions {
	readonly recorded: InMemorySessionRow[] = [];
	readonly seenJtis = new Set<string>();
	readonly ended: string[] = [];

	async record(sid: string | undefined, users: Array<{ id: string }>, everRefreshTokenEncrypted?: string | null): Promise<void> {
		for (const user of users) {
			this.recorded.push({
				sid: sid ?? '',
				userId: user.id,
				isActive: true,
				createdAt: new Date(),
				everRefreshTokenEncrypted: sid && everRefreshTokenEncrypted ? everRefreshTokenEncrypted : null
			});
		}
	}

	/** The slice of the `zitadel_session` repository the refresh-token service uses, over the same records. */
	repository() {
		return {
			findOne: async (options: { where: Record<string, unknown> }) => {
				const found = this.recorded.filter((row) => sessionMatches(row, options.where));
				found.sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
				return found[0] ? { id: `${found[0].sid}:${found[0].userId}`, ...found[0] } : null;
			},
			update: async (where: Record<string, unknown>, patch: Partial<InMemorySessionRow>) => {
				const found = this.recorded.filter((row) => sessionMatches(row, where));
				for (const row of found) {
					Object.assign(row, patch);
				}
				return { affected: found.length };
			}
		};
	}

	async rememberLogoutJti(jti: string): Promise<boolean> {
		if (this.seenJtis.has(jti)) {
			return false;
		}
		this.seenJtis.add(jti);
		return true;
	}

	/** Makes the next end-of-session call fail (as a database error would). */
	failNextEnd = false;
	readonly endedUsers: string[] = [];

	async releaseLogoutJti(jti: string): Promise<void> {
		this.seenJtis.delete(jti);
	}

	async endSessions(sid: string): Promise<number> {
		this.throwIfFailing();
		this.ended.push(sid);
		return this.remove((row) => row.sid === sid);
	}

	async endSessionsOfUsers(userIds: string[]): Promise<number> {
		if (!userIds.length) {
			return 0;
		}
		this.throwIfFailing();
		this.endedUsers.push(...userIds);
		return this.remove((row) => userIds.includes(row.userId));
	}

	private remove(match: (row: { sid: string; userId: string }) => boolean): number {
		const before = this.recorded.length;
		for (let i = this.recorded.length - 1; i >= 0; i--) {
			if (match(this.recorded[i])) {
				this.recorded.splice(i, 1);
			}
		}
		return before - this.recorded.length;
	}

	private throwIfFailing(): void {
		if (this.failNextEnd) {
			this.failNextEnd = false;
			throw new Error('database unavailable');
		}
	}
}
