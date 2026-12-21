import {
	BadRequestException,
	HttpException,
	HttpStatus,
	Injectable,
	Logger,
	NotFoundException,
	ServiceUnavailableException
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { isAxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import { DataSource, QueryRunner, Repository } from 'typeorm';
import { ID, IntegrationEnum } from '@gauzy/contracts';
import {
	IntegrationSettingService,
	isWithinOrganizationBoundary,
	lockConnectionSlots,
	releaseLockConnectionSlot,
	RequestContext,
	takeLockConnectionSlot
} from '@gauzy/core';
import type { IntegrationSetting } from '@gauzy/core';
import { HUBSTAFF_AUTHORIZATION_URL } from './hubstaff.config';
import { HubstaffWaitBudget } from './hubstaff-request-pacer';
import {
	describeHubstaffFailure,
	formatHubstaffFailure,
	HubstaffAuthorizationExpiredException,
	HubstaffRequestException
} from './hubstaff-error';

/**
 * The connection whose stored access a Hubstaff call is made with. Its token is read on the server for each call and
 * renewed there; a client never holds it. Its budget is what the calls made with it may still wait for Hubstaff.
 */
export class HubstaffConnectionAccess {
	constructor(
		readonly integrationId: ID,
		readonly tenantId: ID,
		readonly budget: HubstaffWaitBudget = HubstaffWaitBudget.forSync()
	) {}
}

/** The token an API client that names no connection sent, used as it is, with what its calls may wait. */
export class HubstaffBearerAccess {
	constructor(readonly token: string, readonly budget: HubstaffWaitBudget = HubstaffWaitBudget.forSync()) {}
}

/**
 * What a Hubstaff call is authorized with: a connection, whose stored token the server reads and renews, or, for an
 * API client that names no connection, the token it sent (bare, it may wait as long as a sync).
 */
export type HubstaffAccess = string | HubstaffBearerAccess | HubstaffConnectionAccess;

/** What the refresh route answers: the short-lived access token and its metadata, never the refresh token. */
export interface IHubstaffAccessTokenResponse {
	access_token: string;
	token_type?: string;
	expires_in?: number;
	scope?: string;
}

/** The stored settings of a connection the credentials are read from. */
interface IStoredCredentials {
	readonly ids: Partial<Record<CredentialName, ID>>;
	readonly values: Partial<Record<CredentialName, string>>;
	readonly organizationId?: ID;
}

type CredentialName = 'access_token' | 'refresh_token' | 'client_id' | 'client_secret';

const CREDENTIAL_NAMES: readonly CredentialName[] = ['access_token', 'refresh_token', 'client_id', 'client_secret'];

/** An access token this close to its expiry is renewed before it is used. */
export const HUBSTAFF_RENEW_BEFORE_EXPIRY_MS = 5 * 60 * 1000;

/** How long a call to Hubstaff's token endpoint may take. */
export const HUBSTAFF_TOKEN_REQUEST_TIMEOUT_MS = 60 * 1000;

/**
 * How long a renewal waits for another process renewing the same connection: longer than that renewal's own call
 * may take, so the waiting one reads the tokens it stored instead of renewing a second time.
 */
const RENEW_LOCK_WAIT_SECONDS = 75;

/**
 * When an access token ends, read from its `exp` claim when it is a JSON Web Token. Hubstaff states nothing else a
 * stored token could be checked against, so a token that is not one is renewed only when Hubstaff refuses it.
 *
 * @param token The access token.
 * @returns Its end, or `undefined` when the token does not say.
 */
export function hubstaffTokenExpiry(token: string): Date | undefined {
	const parts = typeof token === 'string' ? token.split('.') : [];
	if (parts.length !== 3) {
		return undefined;
	}
	try {
		const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
		return typeof claims?.exp === 'number' && Number.isFinite(claims.exp) ? new Date(claims.exp * 1000) : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether Hubstaff refused a call for its access token (`401`), so renewing the token and calling again may succeed.
 *
 * @param error What the call threw.
 */
export function isRefusedAccess(error: unknown): boolean {
	return error instanceof HubstaffRequestException && error.getStatus() === HttpStatus.UNAUTHORIZED;
}

/**
 * Holds the Hubstaff credentials of each connection on the server: reads its access token for a call, renews it
 * before it ends and when Hubstaff refuses it, and stores the renewed tokens.
 *
 * - A connection is renewed once at a time: in this process the callers of one connection share one renewal, and
 *   across processes a database lock (PostgreSQL advisory lock, MySQL named lock) makes the second one read the
 *   tokens the first stored instead of renewing again with a refresh token Hubstaff has already replaced.
 * - Each renewed token is written to its own stored setting before it is used; an answer without an access token
 *   changes nothing.
 * - 🛑 No token, secret or code leaves it: failures are described by status, method and path only.
 */
/** A stored credential setting the renewal read is gone: the connection was authorized again meanwhile. */
class CredentialsReplacedError extends Error {
	constructor() {
		super('The Hubstaff credential settings were replaced while the tokens were renewed');
		this.name = 'CredentialsReplacedError';
	}
}

@Injectable()
export class HubstaffCredentialService {
	private readonly logger = new Logger(HubstaffCredentialService.name);

	/** The renewal of each connection under way in this process, shared by every caller of that connection. */
	private static readonly renewals = new Map<string, Promise<IHubstaffAccessTokenResponse>>();

	constructor(
		private readonly _httpService: HttpService,
		private readonly _integrationSettingService: IntegrationSettingService
	) {}

	/**
	 * The access of a connection of the caller's tenant, within the caller's organization boundary: a caller confined
	 * to one organization reaches only that organization's connections and the tenant's own; a tenant admin, and a job
	 * with no signed-in caller, reach every connection of the tenant.
	 *
	 * @param integrationId The connection.
	 * @param options.tenantId The tenant it must belong to; the caller's by default.
	 * @param options.budget What its calls may wait for Hubstaff in total; a sync's two hours by default.
	 * @throws NotFoundException when the tenant has no such connection with a stored token, or it lies outside the
	 * caller's organization boundary.
	 */
	async connection(
		integrationId: ID,
		{ tenantId = RequestContext.currentTenantId(), budget = HubstaffWaitBudget.forSync() }: { tenantId?: ID; budget?: HubstaffWaitBudget } = {}
	): Promise<HubstaffConnectionAccess> {
		const access = new HubstaffConnectionAccess(integrationId, tenantId, budget);
		const stored = tenantId ? await this.read(access) : undefined;
		if (!stored?.values.access_token || !isWithinOrganizationBoundary(stored.organizationId)) {
			throw new NotFoundException('Hubstaff integration not found');
		}
		return access;
	}

	/**
	 * Makes a call with the connection's access token: renewed first when it ends within five minutes, and renewed
	 * then called once more when Hubstaff refuses it.
	 *
	 * @param access The connection.
	 * @param call The call, given the token to send.
	 * @returns What the call answered.
	 * @throws HubstaffAuthorizationExpiredException when Hubstaff refuses the renewed token too: the person has to
	 * authorize the integration again.
	 */
	async withAccessToken<T>(access: HubstaffConnectionAccess, call: (token: string) => Promise<T>): Promise<T> {
		let token = await this.currentToken(access);
		try {
			return await call(token);
		} catch (error) {
			if (!isRefusedAccess(error)) {
				throw error;
			}
			token = (await this.renew(access, token)).access_token;
		}
		try {
			return await call(token);
		} catch (error) {
			if (isRefusedAccess(error)) {
				this.logger.warn(`Hubstaff refused the renewed access token of integration ${access.integrationId}`);
				throw new HubstaffAuthorizationExpiredException();
			}
			throw error;
		}
	}

	/**
	 * Renews the connection's access token now, as the refresh route asks.
	 *
	 * @param access The connection.
	 * @returns The new access token and its metadata.
	 */
	async refresh(access: HubstaffConnectionAccess): Promise<IHubstaffAccessTokenResponse> {
		return await this.renew(access);
	}

	/** The stored access token, renewed first when it is about to end. */
	private async currentToken(access: HubstaffConnectionAccess): Promise<string> {
		const stored = await this.read(access);
		const token = stored.values.access_token;
		if (!token) {
			throw new NotFoundException('Hubstaff integration not found');
		}
		const expiry = hubstaffTokenExpiry(token);
		if (expiry && expiry.getTime() - Date.now() <= HUBSTAFF_RENEW_BEFORE_EXPIRY_MS) {
			return (await this.renew(access, token)).access_token;
		}
		return token;
	}

	/**
	 * Renews the connection's tokens, once at a time.
	 *
	 * @param access The connection.
	 * @param stale The access token found too old or refused; when the stored one is no longer it, another caller
	 * renewed it meanwhile and the stored one is answered instead.
	 */
	private async renew(access: HubstaffConnectionAccess, stale?: string): Promise<IHubstaffAccessTokenResponse> {
		const key = `${access.tenantId}:${access.integrationId}`;
		const running = HubstaffCredentialService.renewals.get(key);
		if (running) {
			return await running;
		}
		const renewal = this.withRenewLock(
			access,
			() => this.renewNow(access, stale),
			() => this.renewedElsewhere(access, stale)
		);
		HubstaffCredentialService.renewals.set(key, renewal);
		try {
			return await renewal;
		} finally {
			HubstaffCredentialService.renewals.delete(key);
		}
	}

	/**
	 * For a caller that could not take the renewal lock while another process holds it: the token that process stored,
	 * once it differs from the stale one. Renewing without the lock could use a refresh token Hubstaff is replacing.
	 *
	 * @throws ServiceUnavailableException when no renewed token is stored yet.
	 */
	private async renewedElsewhere(access: HubstaffConnectionAccess, stale?: string): Promise<IHubstaffAccessTokenResponse> {
		const current = (await this.read(access)).values.access_token;
		if (stale !== undefined && current && current !== stale) {
			return { access_token: current };
		}
		throw new ServiceUnavailableException('The Hubstaff connection is being renewed. Try again shortly.');
	}

	/**
	 * Reads the stored tokens again and, unless another process has just renewed them, asks Hubstaff for new ones.
	 *
	 * A connection authorized again while Hubstaff answered has other settings by then: the renewed tokens are not
	 * stored over them, and the access token of that authorization is answered instead.
	 */
	private async renewNow(access: HubstaffConnectionAccess, stale?: string): Promise<IHubstaffAccessTokenResponse> {
		const stored = await this.read(access);
		const current = stored.values.access_token;
		if (stale !== undefined && current && current !== stale) {
			return { access_token: current };
		}

		const { refresh_token, client_id, client_secret } = stored.values;
		if (!refresh_token) {
			this.logger.warn(`Hubstaff connection ${access.integrationId} has no refresh token to renew its access with`);
			throw new HubstaffAuthorizationExpiredException();
		}

		const form = new URLSearchParams();
		form.append('grant_type', 'refresh_token');
		form.append('refresh_token', refresh_token);
		form.append('client_id', client_id ?? '');
		form.append('client_secret', client_secret ?? '');

		let tokens: Record<string, unknown>;
		try {
			const response = await firstValueFrom(
				this._httpService.post(`${HUBSTAFF_AUTHORIZATION_URL}/access_tokens`, form, {
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					timeout: HUBSTAFF_TOKEN_REQUEST_TIMEOUT_MS
				})
			);
			tokens = (response?.data ?? {}) as Record<string, unknown>;
		} catch (error) {
			throw this.renewalFailure(access, error);
		}

		// Checked before anything is stored: an answer without an access token must not blank the stored one.
		const accessToken = tokens.access_token;
		if (typeof accessToken !== 'string' || !accessToken.trim()) {
			throw new BadRequestException('Hubstaff did not return a valid access token');
		}
		const refreshToken = typeof tokens.refresh_token === 'string' && tokens.refresh_token.trim() ? tokens.refresh_token : undefined;

		try {
			// Both tokens are stored together or not at all: a new access token beside a replaced refresh token would
			// fail at the next renewal.
			const repository = this._integrationSettingService.typeOrmIntegrationSettingRepository;
			await repository.manager.transaction(async (manager) => {
				const settings = manager.getRepository(repository.target);
				await this.store(settings, access, stored, 'access_token', accessToken);
				// Hubstaff does not always rotate the refresh token: the stored one stays when none came back.
				if (refreshToken) {
					await this.store(settings, access, stored, 'refresh_token', refreshToken);
				}
			});
		} catch (error) {
			if (error instanceof CredentialsReplacedError) {
				return this.storedSince(access);
			}
			// The database's error may quote the values it was writing.
			this.logger.warn(
				`Hubstaff connection ${access.integrationId}: storing its renewed tokens failed (${error instanceof Error ? error.name : typeof error})`
			);
			throw new BadRequestException('Could not refresh the Hubstaff access token');
		}

		return {
			access_token: accessToken,
			...(typeof tokens.token_type === 'string' ? { token_type: tokens.token_type } : {}),
			...(typeof tokens.expires_in === 'number' ? { expires_in: tokens.expires_in } : {}),
			...(typeof tokens.scope === 'string' ? { scope: tokens.scope } : {})
		};
	}

	/**
	 * The exception a failed renewal is answered with: a refusal by Hubstaff (`400`, `401`) means the authorization
	 * must be given again; anything else (no answer, a server error) is described by status, method and path only.
	 */
	private renewalFailure(access: HubstaffConnectionAccess, error: unknown): HttpException {
		const failure = describeHubstaffFailure(error);
		this.logger.warn(`${formatHubstaffFailure('token refresh', failure)} for connection ${access.integrationId}`);

		if (isAxiosError(error) && (failure.status === HttpStatus.BAD_REQUEST || failure.status === HttpStatus.UNAUTHORIZED)) {
			return new HubstaffAuthorizationExpiredException();
		}
		return new HubstaffRequestException(failure, 'Could not refresh the Hubstaff access token', HttpStatus.BAD_GATEWAY);
	}

	/** Reads the connection's credential settings within its tenant. */
	private async read(access: HubstaffConnectionAccess): Promise<IStoredCredentials> {
		// A Hubstaff connection's only: tokens another provider keeps in the same settings are never sent to Hubstaff
		const rows = await this._integrationSettingService.typeOrmIntegrationSettingRepository.find({
			where: {
				integrationId: access.integrationId,
				tenantId: access.tenantId,
				integration: { name: IntegrationEnum.HUBSTAFF }
			}
		});
		const ids: IStoredCredentials['ids'] = {};
		const values: IStoredCredentials['values'] = {};
		let organizationId: ID | undefined;

		for (const row of rows ?? []) {
			const name = row.settingsName as CredentialName;
			if (CREDENTIAL_NAMES.includes(name)) {
				ids[name] = row.id;
				values[name] = row.settingsValue;
				organizationId = organizationId ?? row.organizationId;
			}
		}
		return { ids, values, organizationId };
	}

	/** The access token stored for a connection authorized again while its tokens were renewed. */
	private async storedSince(access: HubstaffConnectionAccess): Promise<IHubstaffAccessTokenResponse> {
		const current = (await this.read(access)).values.access_token;
		this.logger.warn(
			`Hubstaff connection ${access.integrationId} was authorized again while its tokens were renewed: ` +
				(current ? 'using the tokens of that authorization' : 'it has no access token now')
		);
		if (!current) {
			throw new HubstaffAuthorizationExpiredException();
		}
		return { access_token: current };
	}

	/**
	 * Writes one renewed token to its own stored setting, or adds the setting when the connection has none.
	 *
	 * @throws CredentialsReplacedError when the setting read before the renewal is gone: the connection was authorized
	 * again meanwhile, and its new settings are left as they are.
	 */
	private async store(
		repository: Repository<IntegrationSetting>,
		access: HubstaffConnectionAccess,
		stored: IStoredCredentials,
		name: CredentialName,
		value: string
	) {
		const id = stored.ids[name];

		if (id) {
			const result = await repository.update({ id, tenantId: access.tenantId }, { settingsValue: value });
			// A driver that does not count the rows it changed leaves `affected` out
			if (result?.affected === 0) {
				throw new CredentialsReplacedError();
			}
			return;
		}
		await repository.save(
			repository.create({
				integrationId: access.integrationId,
				tenantId: access.tenantId,
				organizationId: stored.organizationId,
				settingsName: name,
				settingsValue: value
			})
		);
	}

	/**
	 * Runs `work` alone among the renewals of the same connection in every API process. The lock is held on a
	 * connection of its own, under the process's budget of lock connections, while `work` runs on the others. On
	 * SQLite or a pool of one connection, `work` runs with this process's own order only: it reads the stored tokens
	 * first, so a renewal another process finished meanwhile is still seen. When the lock cannot be had in time,
	 * another process is renewing: `whenBusy` runs instead of `work`.
	 */
	private async withRenewLock<T>(
		access: HubstaffConnectionAccess,
		work: () => Promise<T>,
		whenBusy: () => Promise<T>
	): Promise<T> {
		const dataSource: DataSource | undefined =
			this._integrationSettingService.typeOrmIntegrationSettingRepository?.manager?.connection;
		const type = dataSource?.options?.type;
		const slots = lockConnectionSlots(dataSource?.options as { poolSize?: number; extra?: { max?: number } });
		if (!dataSource || (type !== 'postgres' && type !== 'mysql') || slots < 1) {
			return await work();
		}

		const lockName = `hubstaff-refresh:${access.integrationId}`;
		await takeLockConnectionSlot(slots);
		let runner: QueryRunner | undefined;
		let locked = false;
		try {
			try {
				runner = dataSource.createQueryRunner();
				await runner.connect();
				if (type === 'postgres') {
					await runner.startTransaction();
					await runner.query(`SET LOCAL lock_timeout = '${RENEW_LOCK_WAIT_SECONDS}s'`);
					await runner.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockName]);
					locked = true;
				} else {
					const [row] = await runner.query(`SELECT GET_LOCK(?, ${RENEW_LOCK_WAIT_SECONDS}) AS \`acquired\``, [
						`gauzy:${lockName}`
					]);
					locked = Number(row?.acquired) === 1;
				}
			} catch (error) {
				this.logger.warn(
					`Hubstaff connection ${access.integrationId}: renewal lock not taken (${error instanceof Error ? error.name : typeof error})`
				);
			}
			return locked ? await work() : await whenBusy();
		} finally {
			await this.releaseRenewLock(runner, type, lockName, locked);
			releaseLockConnectionSlot();
		}
	}

	/** Gives the renewal lock and its connection back. Never throws. */
	private async releaseRenewLock(runner: QueryRunner | undefined, type: string, lockName: string, locked: boolean) {
		if (!runner) {
			return;
		}
		try {
			if (type === 'postgres') {
				if (runner.isTransactionActive) {
					await (locked ? runner.commitTransaction() : runner.rollbackTransaction());
				}
			} else if (locked) {
				await runner.query('SELECT RELEASE_LOCK(?)', [`gauzy:${lockName}`]);
			}
		} catch (error) {
			this.logger.warn(`Hubstaff renewal lock release failed (${error instanceof Error ? error.name : typeof error})`);
		} finally {
			await runner.release().catch(() => undefined);
		}
	}
}
