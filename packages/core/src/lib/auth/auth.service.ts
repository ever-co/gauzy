// cspell:ignore onboarded
import {
	SocialAuthService,
	OAuthAppAuthorizationRequest,
	OAuthAppTokenRequest,
	OAuthAppTokenResponse,
	OAuthAppConfig,
	OAuthAppPendingRequest,
	SocialSignInAuthData
} from '@gauzy/auth';
import { IAppIntegrationConfig } from '@gauzy/common';
import { environment } from '@gauzy/config';
import { DEMO_PASSWORD_LESS_MAGIC_CODE } from '@gauzy/constants';
import {
	IAuthResponse,
	IChangePasswordRequest,
	ID,
	IEmployee,
	ILastOrganization,
	ILastTeam,
	IOrganizationTeam,
	IPasswordReset,
	IResetPasswordRequest,
	ISigninCodeRequestInput,
	ISocialAccount,
	ISocialAccountBase,
	ISocialAccountExistUser,
	ISocialAccountLogin,
	ITenant,
	ITokenPair,
	ITwoFactorVerifyInput,
	IUser,
	IUserCodeInput,
	IUserEmailInput,
	IUserLoginInput,
	IUserRegistrationInput,
	IUserSigninWorkspaceResponse,
	IUserTokenInput,
	IUserLoginInput as IUserWorkspaceSigninInput,
	IWorkspaceResponse,
	LanguagesEnum,
	PermissionsEnum,
	ProviderEnum,
	RolesEnum
} from '@gauzy/contracts';
import { buildQueryString, deepMerge, generateAlphaNumericCode, isNotEmpty } from '@gauzy/utils';
import { wrap } from '@mikro-orm/core';
import type { EntityManager as MikroOrmEntityManager } from '@mikro-orm/core';
import { HttpService } from '@nestjs/axios';
import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	InternalServerErrorException,
	Logger,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
	UnauthorizedException
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { CommandBus } from '@nestjs/cqrs';
import { decode, JsonWebTokenError, JwtPayload } from 'jsonwebtoken';
import * as moment from 'moment';
import { DataSource, DeepPartial, EntityManager, In, IsNull, MoreThanOrEqual, Not, SelectQueryBuilder } from 'typeorm';
import { pick } from 'underscore';
import { AccessTokenService } from '../access-token/access-token.service';
import { accessTokenCarriesPermissions } from './access-token-claims';
import { IAccessTokenMetadata } from '../access-token/type.token';
import { EmployeeService } from '../employee/employee.service';
import { TypeOrmEmployeeRepository } from '../employee/repository/type-orm-employee.repository';
import { MikroOrmEmployeeRepository } from '../employee/repository/mikro-orm-employee.repository';
import { EventBus } from '../event-bus/event-bus';
import { AccountRegistrationEvent } from '../event-bus/events';
import { PasswordHashService } from '../password-hash/password-hash.service';
import { RefreshTokenService } from '../refresh-token/refresh-token.service';
import { IRefreshTokenMetadata } from '../refresh-token/type.token';
import { UserOrganizationService } from '../user-organization/user-organization.services';
import { MikroOrmUserRepository } from '../user/repository/mikro-orm-user.repository';
import { TypeOrmUserRepository } from '../user/repository/type-orm-user.repository';
import { UserService } from '../user/user.service';
import { RequestContext } from './../core/context';
import { DATABASE_UNAVAILABLE_MESSAGE, isDatabaseUnavailableError } from './../core/errors/database-unavailable';
import { IAuthenticatedUser } from './../core/context/types';
import { assertGraphNotForeign } from './../core/crud/nested-graph-ownership.helper';
import { runOutsideOrganizationBoundary } from './../core/crud/organization-boundary';
import { OrganizationTeam, Tenant, User } from './../core/entities/internal';
import { Employee } from '../employee/employee.entity';
import { freshTimestamp, getORMType, MultiORM, MultiORMEnum, parseTypeORMFindToMikroOrm } from './../core/utils';
import { withoutDummyImageHost } from '../placeholder-image/placeholder-image-url';
import { prepareSQLQuery as p } from './../database/database.helper';
import { EmailService } from './../email-send/email.service';
import { ImportRecordUpdateOrCreateCommand } from './../export-import/import-record';
import { TypeOrmOrganizationTeamRepository } from './../organization-team/repository/type-orm-organization-team.repository';
import { MikroOrmOrganizationTeamRepository } from './../organization-team/repository/mikro-orm-organization-team.repository';
import { PasswordResetCreateCommand, PasswordResetGetCommand } from './../password-reset/commands';
import { TypeOrmPasswordResetRepository } from './../password-reset/repository/type-orm-password-reset.repository';
import { MikroOrmPasswordResetRepository } from './../password-reset/repository/mikro-orm-password-reset.repository';
import { RoleService } from './../role/role.service';
import { contributedVerdict } from './../role/authorization-state-contributor';
import { isDeactivatedEmployee } from './deactivated-employee';
import { isPlaceholderAccount } from './placeholder-account';
import { EmailConfirmationService } from './email-confirmation.service';
import {
	allowedEmailLink,
	allowedEmailLinkOrigins,
	emailLinkOrigin,
	isAllowedEmailLink,
	warnRejectedEmailLink,
	withAllowedEmailLinks
} from './email-link-origin';
import { signupRequiresEmailVerification } from './signup-email-verification';
import { canResetPasswordByEmail } from './auth-switches/admin-password-reset';
import {
	SOCIAL_SIGNIN_UNCONFIRMED_ACCOUNT_MESSAGE,
	socialSigninRequiresVerifiedAccount
} from './social-signin-verified-account';
import { SocialAccountService } from './social-account/social-account.service';
import {
	IVerifiedSocialIdentity,
	SOCIAL_AUTH_FAILED_MESSAGE,
	verifySocialAccessToken
} from './social-account/token-verification/verify-oauth-tokens';
import {
	isNonEmptyString,
	PurposeTokenError,
	signPurposeToken,
	TokenPurposeEnum,
	verifyPurposeToken
} from './purpose-token';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createClient } from 'redis';
import { EVER_REDIS_CLIENT } from '../redis/redis.module';
import { OAuthClientService } from './oauth-client/oauth-client.service';
import { OAuthClient } from './oauth-client/oauth-client.entity';
import { awaitingOwnerToken, holdsProvenAddress } from './proven-address';
import { accountsOfAddress, isSameAddress } from './same-address';
import { EntitlementResult, StripeSubscriptionService } from '../shared/billing/stripe-subscription.service';
import { paywallCheckoutUrl } from '../shared/guards/subscription-required.guard';
import { TermsAcceptanceService } from '../terms-acceptance/terms-acceptance.service';
import { passwordResetConsumeWhere } from '../shared/single-use/claim-criteria';
import { LoginAttemptScope, LoginAttemptService } from './login-attempt.service';
import { assertFirstPartyRequest } from './oauth-app-first-party';
import {
	IWorkspaceOpening,
	unfinishedAccountWhere,
	WORKSPACE_ADDRESS_UNPROVEN_MESSAGE,
	WORKSPACE_OPENING_IN_PROGRESS_MESSAGE,
	WORKSPACE_SUBSCRIPTION_REQUIRED_MESSAGE,
	WorkspaceAccounts,
	workspaceAccountFieldsOf
} from './open-workspace';
import {
	buildOAuthAppTokenGrant,
	narrowPermissionsToOAuthAppScopes,
	narrowRolesToOAuthAppScopes
} from './oauth-app-scope';
import { proveAddressForSession, sessionProvesAddress } from './user-session/session-address-proof';
import { isIssuedForCurrentPassword, passwordFingerprintOf } from './workspace-signin-password';
import {
	IUserSessionClaims,
	keepSessionForRequest,
	readSessionClaims,
	sessionForMint,
	sessionOfRefreshToken
} from './user-session/user-session-claims';
import { sessionSourceOf } from './user-session/user-session-client';
import { UserSessionService } from './user-session/user-session.service';
import {
	TwoFactorChallengeClaims,
	TwoFactorRequiredException,
	twoFactorRequiredFor,
	verifyTwoFactorChallenge
} from './two-factor/two-factor-challenge';
import { UserTwoFactorService } from './two-factor/user-two-factor.service';

/**
 * A token could not be minted because the database was unreachable (a user, employee or sign-out marker read): a 503
 * the client retries with the same token, as `JwtStrategy` answers, never a 401 that makes it sign in again.
 */
function throwIfDatabaseUnavailable(error: unknown): void {
	if (isDatabaseUnavailableError(error)) {
		throw new ServiceUnavailableException(DATABASE_UNAVAILABLE_MESSAGE, { cause: error });
	}
}

/** What a workspace sign-in token says: the account it opens, and whether its holder proved they hold the address. */
interface IWorkspaceSigninClaims {
	userId: string;
	email: string;
	tenantId?: string | null;
	holdsAddress?: boolean;
	passwordFingerprint?: string;
}

@Injectable()
export class AuthService extends SocialAuthService {
	// Get the type of the Object-Relational Mapping (ORM) used in the application.
	private readonly ormType: MultiORM = getORMType();
	private readonly logger = new Logger(AuthService.name);
	private static readonly OAUTH_CODE_CACHE_PREFIX = 'oauth_app_code:';
	private static readonly OAUTH_CODE_TTL_MS = 10 * 60 * 1000;
	private static readonly OAUTH_REQUEST_CACHE_PREFIX = 'oauth_app_request:';
	private static readonly OAUTH_REQUEST_TTL_MS = 10 * 60 * 1000;

	/**
	 * Authorization-code jti values already claimed by this process, used to make the non-Redis
	 * token-exchange path single-use. Entries expire with the codes they guard. Deployments with
	 * Redis wired use GETDEL instead and never touch this set.
	 */
	private readonly consumedOAuthCodes = new Set<string>();

	constructor(
		private readonly typeOrmUserRepository: TypeOrmUserRepository,
		private readonly mikroOrmUserRepository: MikroOrmUserRepository,
		private readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		private readonly mikroOrmEmployeeRepository: MikroOrmEmployeeRepository,
		private readonly typeOrmOrganizationTeamRepository: TypeOrmOrganizationTeamRepository,
		private readonly mikroOrmOrganizationTeamRepository: MikroOrmOrganizationTeamRepository,
		private readonly emailConfirmationService: EmailConfirmationService,
		private readonly userService: UserService,
		private readonly employeeService: EmployeeService,
		private readonly roleService: RoleService,
		private readonly emailService: EmailService,
		private readonly userOrganizationService: UserOrganizationService,
		private readonly commandBus: CommandBus,
		private readonly httpService: HttpService,
		private readonly socialAccountService: SocialAccountService,
		private readonly eventBus: EventBus,
		@Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
		@Optional() @Inject(EVER_REDIS_CLIENT) private readonly redisClient: ReturnType<typeof createClient> | null,
		private readonly passwordHashService: PasswordHashService,
		private readonly refreshTokenService: RefreshTokenService,
		private readonly accessTokenService: AccessTokenService,
		private readonly typeOrmPasswordResetRepository: TypeOrmPasswordResetRepository,
		private readonly mikroOrmPasswordResetRepository: MikroOrmPasswordResetRepository,
		private readonly oauthClientService: OAuthClientService,
		private readonly termsAcceptanceService: TermsAcceptanceService,
		private readonly loginAttemptService: LoginAttemptService,
		// Whether a sign-in asks for a code: a session is issued only after it (ever-co/ever-gauzy#11916)
		private readonly userTwoFactorService: UserTwoFactorService,
		// Signs every session of a user out when their password is reset
		private readonly userSessionService: UserSessionService,
		// The signup paywall, which opening a workspace honours too (inert unless billing is configured)
		@Optional() private readonly stripeSubscriptionService?: StripeSubscriptionService
	) {
		super();
	}

	/**
	 * Serializes the provided entity based on the ORM type.
	 * @param entity The entity to be serialized.
	 * @returns The serialized entity.
	 */
	private serialize<T extends object>(entity: T): T {
		if (this.ormType === MultiORMEnum.MikroORM) {
			// If using MikroORM, use wrap(entity).toJSON() for serialization
			return wrap(entity).toJSON() as T;
		}
		// If using other ORM types, return the entity as is
		return entity;
	}

	private signOAuthAppPayload(payload: string, secret: string): string {
		return createHmac('sha256', secret).update(payload).digest('base64url');
	}

	private parseOAuthAppCode(
		code: string,
		secret: string
	): {
		jti: string;
		userId: string;
		tenantId: string;
		clientId: string;
		redirectUri: string;
		scope: string;
		exp: number;
		organizationId?: string | null;
	} {
		const [version, payloadB64, sig] = code.split('.');
		if (version !== 'v1' || !payloadB64 || !sig) {
			throw new UnauthorizedException('Invalid authorization code');
		}

		const expectedSig = this.signOAuthAppPayload(payloadB64, secret);
		const sigBuf = Buffer.from(sig, 'base64url');
		const expectedBuf = Buffer.from(expectedSig, 'base64url');
		if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
			throw new UnauthorizedException('Invalid authorization code signature');
		}

		let payload: {
			jti: string;
			userId: string;
			tenantId: string;
			clientId: string;
			redirectUri: string;
			scope: string;
			exp: number;
			organizationId?: string | null;
		};
		try {
			const payloadJson = Buffer.from(payloadB64, 'base64url').toString();
			payload = JSON.parse(payloadJson);
		} catch {
			throw new UnauthorizedException('Invalid authorization code payload');
		}

		if (!payload.jti || !payload.userId || !payload.tenantId || !payload.clientId || !payload.redirectUri) {
			throw new UnauthorizedException('Invalid authorization code payload');
		}
		if (payload.organizationId != null && typeof payload.organizationId !== 'string') {
			throw new UnauthorizedException('Invalid authorization code payload');
		}

		return payload;
	}

	/**
	 * Store a pending OAuth authorization request in cache.
	 */
	public async storeOAuthAppPendingRequest(request: OAuthAppPendingRequest): Promise<void> {
		const cacheKey = `${AuthService.OAUTH_REQUEST_CACHE_PREFIX}${request.requestId}`;
		const value = JSON.stringify(request);
		if (this.redisClient) {
			await this.redisClient.set(cacheKey, value, { PX: AuthService.OAUTH_REQUEST_TTL_MS });
		} else {
			await this.cacheManager.set(cacheKey, value, AuthService.OAUTH_REQUEST_TTL_MS);
		}
	}

	/**
	 * Retrieve a pending OAuth authorization request from cache.
	 */
	public async getOAuthAppPendingRequest(requestId: string): Promise<OAuthAppPendingRequest | null> {
		const cacheKey = `${AuthService.OAUTH_REQUEST_CACHE_PREFIX}${requestId}`;
		let value: string | null;
		if (this.redisClient) {
			// node-redis 6 types a reply as string | Buffer.
			value = (await this.redisClient.get(cacheKey))?.toString() ?? null;
		} else {
			value = (await this.cacheManager.get<string>(cacheKey)) ?? null;
		}
		if (!value) return null;
		return JSON.parse(value) as OAuthAppPendingRequest;
	}

	/**
	 * Delete a pending OAuth authorization request from cache.
	 */
	public async deleteOAuthAppPendingRequest(requestId: string): Promise<void> {
		const cacheKey = `${AuthService.OAUTH_REQUEST_CACHE_PREFIX}${requestId}`;
		if (this.redisClient) {
			await this.redisClient.del(cacheKey);
		} else {
			await this.cacheManager.del(cacheKey);
		}
	}

	/**
	 * Map an `OAuthClient` registry row → the `OAuthAppConfig` view used
	 * by the auth pipeline. Carries the `clientSecretHash` (NEVER plaintext)
	 * because the `/token` exchange validates incoming secrets via
	 * `OAuthClientService.validateClientSecret` (constant-time scrypt).
	 */
	private mapOAuthClientToConfig(client: OAuthClient): OAuthAppConfig {
		return {
			clientId: client.clientId,
			clientSecretHash: client.clientSecretHash ?? null,
			codeSecret: client.codeSecret,
			redirectUris: client.redirectUris ?? [],
			name: client.name,
			description: client.description ?? null,
			allowedScopes: client.allowedScopes ?? [],
			allowedGrantTypes: (client.allowedGrantTypes ?? []) as string[],
			pkceRequired: client.pkceRequired,
			accessTokenTtl: client.accessTokenTtl,
			tenantId: client.tenantId ?? null,
			clientType: client.clientType
		};
	}

	/**
	 * Whether the third-party app an access token was issued to is still registered and active.
	 *
	 * @param clientId The public id the token names.
	 */
	public async isOAuthAppActive(clientId: string): Promise<boolean> {
		return await this.oauthClientService.isClientActive(clientId);
	}

	/**
	 * Resolve an OAuth client by its public `clientId` from the
	 * `oauth_clients` registry. Throws `NotFoundException` (mapped to
	 * `400 invalid_client` by the controller) when the row does not
	 * exist or is inactive. There is no env-var fallback — every
	 * third-party app must be registered via `POST /oauth/clients`.
	 */
	public async resolveOAuthClient(clientId: string): Promise<OAuthAppConfig> {
		if (!clientId) {
			throw new BadRequestException('Invalid client_id');
		}
		const client = await this.oauthClientService.findByClientId(clientId);
		return this.mapOAuthClientToConfig(client);
	}

	public async createOAuthAppAuthorizationCode(request: OAuthAppAuthorizationRequest): Promise<string> {
		// The consent is the user's, given in their own session. A third-party app's token approving it would let an app
		// grant itself (or another client) any scope that client may request (owner decision Q12).
		assertFirstPartyRequest('Approving an application');

		const config = await this.resolveOAuthClient(request.clientId);

		// Verify the client is allowed for the requesting tenant
		// Global clients (tenantId=null) can be used by any tenant
		// Tenant-scoped clients can only be used by their owning tenant
		const requestTenantId = RequestContext.currentTenantId();
		if (config.tenantId && config.tenantId !== requestTenantId) {
			throw new BadRequestException('OAuth client is not available for this tenant');
		}

		// Enforce that the client is allowed to use the authorization_code grant
		if (
			config.allowedGrantTypes &&
			config.allowedGrantTypes.length > 0 &&
			!config.allowedGrantTypes.includes('authorization_code')
		) {
			throw new BadRequestException('Client is not allowed to use authorization_code grant');
		}

		if (!this.isOAuthAppRedirectUriAllowed(request.redirectUri, config)) {
			throw new BadRequestException('Invalid redirect_uri');
		}

		// Always validate scopes - even when allowedScopes is empty,
		// the request should not specify scopes unless they're explicitly allowed
		if (request.scope) {
			const requested = request.scope.split(/\s+/).filter(Boolean);
			if (requested.length > 0) {
				// If client has no allowed scopes defined, reject all scope requests
				if (!config.allowedScopes || config.allowedScopes.length === 0) {
					throw new BadRequestException('This client does not allow any scopes');
				}
				if (!requested.every((s) => config.allowedScopes!.includes(s))) {
					throw new BadRequestException('Requested scope is not allowed for this client');
				}
			}
		}

		// The organization the access token will be scoped to: the one the approving session works in. Without it the
		// exchange minted the token for whichever employee record of the user the database returned first, so a member
		// of two organizations got an app (Zapier, Activepieces...) pinned to an arbitrary one of them, and the
		// organization boundary then confined the app there. It is checked like `switchOrganization` checks a target:
		// an active, non-archived membership of the user, in the user's tenant.
		const organizationId = request.organizationId || null;
		if (
			organizationId &&
			!(await this.hasActiveOrganizationMembership(request.userId, organizationId, request.tenantId))
		) {
			throw new ForbiddenException(
				'Not a member of your current organization: switch to one of yours and approve again'
			);
		}

		const now = Math.floor(Date.now() / 1000);
		const jti = randomBytes(32).toString('base64url');
		const exp = now + AuthService.OAUTH_CODE_TTL_MS / 1000;
		const scope = request.scope ?? '';

		const payload = {
			jti,
			userId: request.userId,
			tenantId: request.tenantId,
			organizationId,
			clientId: request.clientId,
			redirectUri: request.redirectUri,
			scope,
			exp
		};

		const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
		const signature = this.signOAuthAppPayload(payloadB64, config.codeSecret);

		const cacheKey = `${AuthService.OAUTH_CODE_CACHE_PREFIX}${jti}`;
		if (this.redisClient) {
			await this.redisClient.set(cacheKey, 'valid', { PX: AuthService.OAUTH_CODE_TTL_MS });
		} else {
			await this.cacheManager.set(cacheKey, 'valid', AuthService.OAUTH_CODE_TTL_MS);
		}

		return `v1.${payloadB64}.${signature}`;
	}

	public async exchangeOAuthAppAuthorizationCode(request: OAuthAppTokenRequest): Promise<OAuthAppTokenResponse> {
		const config = await this.resolveOAuthClient(request.clientId);

		// Validate the presented client_secret against the per-client
		// scrypt hash from the registry. Public clients (null hash) will
		// fail here — PKCE for public clients is deferred to a later phase.
		const secretValid = await this.oauthClientService.validateClientSecret(
			config.clientSecretHash,
			request.clientSecret
		);
		if (!secretValid) {
			throw new UnauthorizedException('Invalid client credentials');
		}

		if (!this.isOAuthAppRedirectUriAllowed(request.redirectUri, config)) {
			throw new BadRequestException('Invalid redirect_uri');
		}

		const payload = this.parseOAuthAppCode(request.code, config.codeSecret);
		const now = Math.floor(Date.now() / 1000);

		if (payload.exp <= now) {
			throw new UnauthorizedException('Authorization code expired');
		}

		if (payload.clientId !== request.clientId || payload.redirectUri !== request.redirectUri) {
			throw new UnauthorizedException('Authorization code mismatch');
		}

		// Single-use enforcement via atomic GETDEL (Redis) or get-then-del fallback
		const cacheKey = `${AuthService.OAUTH_CODE_CACHE_PREFIX}${payload.jti}`;
		let codeState: string | null;

		if (this.redisClient) {
			// Atomic get-and-delete: prevents race conditions in multi-instance deployments
			codeState = (await this.redisClient.getDel(cacheKey))?.toString() ?? null;
		} else if (this.consumedOAuthCodes.has(payload.jti)) {
			// Already claimed by an exchange that is still in flight, or by one that completed.
			codeState = null;
		} else {
			// Non-Redis fallback, single instance only. `await get()` followed by `await del()` is
			// NOT single-use safe on its own: the await between them yields the event loop, so two
			// exchanges of the same code both observe it as live and both mint an access token —
			// exactly what RFC 6749 forbids. Node runs one thread, so a SYNCHRONOUS check-and-insert
			// is the atomic claim that the two-step cache dance cannot be. The claim is recorded
			// BEFORE the first await, which is what closes the window.
			this.consumedOAuthCodes.add(payload.jti);

			// The jti cannot be replayed past its own expiry (checked above), so the set only needs
			// to outlive the code itself. unref() keeps this timer from holding the process open.
			setTimeout(() => this.consumedOAuthCodes.delete(payload.jti), AuthService.OAUTH_CODE_TTL_MS).unref();

			try {
				codeState = (await this.cacheManager.get<string>(cacheKey)) ?? null;
			} catch (error) {
				// The read failed, so this claim guards a code we never proved was live. Hand it
				// back, or a transient cache error would lock a legitimate first exchange out for
				// the code's whole lifetime.
				this.consumedOAuthCodes.delete(payload.jti);
				throw error;
			}

			await this.cacheManager.del(cacheKey);
		}

		if (!codeState) {
			throw new UnauthorizedException('Authorization code already used');
		}

		// Mint the token for the organization the user approved the app in, with the user's employee record of that
		// organization (`getJwtAccessToken` looks it up there). A code issued before the organization was recorded
		// carries none and keeps the old behaviour. The membership is checked again because it may have been revoked
		// since the approval: a token naming it would be refused by `JwtStrategy` on every request anyway.
		const organizationId = payload.organizationId || undefined;
		if (
			organizationId &&
			!(await this.hasActiveOrganizationMembership(payload.userId, organizationId, payload.tenantId))
		) {
			throw new UnauthorizedException('Authorization code is no longer valid');
		}

		// The token carries the client and the scopes the user approved: `JwtStrategy` holds every request it
		// authenticates to them (owner decision Q12, see oauth-app-scope.ts). A code issued before the scopes were
		// enforced carries its approved `scope` too, so its token is scoped all the same.
		const accessToken = await this.getJwtAccessToken(
			{
				id: payload.userId,
				tenantId: payload.tenantId
			},
			organizationId,
			{ oauthApp: buildOAuthAppTokenGrant(request.clientId, payload.scope) }
		);

		// Per-client `accessTokenTtl` is configured on the registry row but
		// `getJwtAccessToken` currently always signs with the global
		// `JWT_TOKEN_EXPIRATION_TIME`. Reporting the per-client TTL would
		// mislead clients into premature / late refreshes, so return the
		// actual JWT lifetime until TTL-aware signing lands.
		const expiresIn = Number(environment.JWT_TOKEN_EXPIRATION_TIME) || 86400;

		this.logger.log(
			`OAuth app token exchanged for userId=${payload.userId}, tenantId=${payload.tenantId}, ` +
				`organizationId=${organizationId ?? 'none'}, clientId=${request.clientId}, ` +
				`scope="${payload.scope ?? ''}", expiresIn=${expiresIn}s`
		);

		return {
			accessToken,
			expiresIn,
			tokenType: 'Bearer',
			scope: payload.scope ?? ''
		};
	}

	/**
	 * User Login Request
	 *
	 * @param email The user's email address
	 * @param password The user's password
	 * @returns A Promise that resolves to the authentication response or null
	 */
	async login({ email, password }: IUserLoginInput): Promise<IAuthResponse | null> {
		// Per-ACCOUNT brute-force control, checked before any credential work and OUTSIDE the catch
		// below (which rewrites every failure into a 401 — a lockout has to surface as a 429).
		// The @Throttle on the route is keyed on the client address; this counter is not, so
		// changing address between attempts no longer buys a fresh allowance.
		const attempt = await this.loginAttemptService.begin(LoginAttemptScope.PASSWORD, email);

		try {
			// Find ALL users by email
			const found = await this.userService.find({
				where: { email, isActive: true, isArchived: false, hash: Not(IsNull()) },
				relations: { role: true },
				order: { updatedAt: 'DESC' } // Order by update time, latest first
			});
			// Failed attempts are counted per address: another spelling must not reach the same account with a new count
			const users = accountsOfAddress(found, email);

			// If no users are found, throw an error
			if (!users || users.length === 0) {
				throw new UnauthorizedException();
			}

			// Validate each user individually to avoid cascade failures
			const userValidations = [];

			for (const user of users) {
				// Check password using PasswordHashService (supports bcrypt and scrypt)
				let isPasswordValid = false;
				try {
					isPasswordValid = await this.passwordHashService.verify(password, user.hash);
				} catch (hashError) {
					// We don't log "errors" below because we might have many such users whose passwords are different, really!
					// console.error(`Password comparison failed for user ${user.id}: ${hashError.message}`);
					continue; // Skip this user if hash verification fails
				}
				if (!isPasswordValid) {
					continue; // Skip this user if password doesn't match
				}

				// Progressive password hash migration: rehash with new algorithm if needed
				if (this.passwordHashService.needsRehash(user.hash)) {
					try {
						const newHash = await this.passwordHashService.hash(password);
						await this.userService.changePassword(user.id, newHash);
					} catch (rehashError) {
						// Log but don't fail login if rehash fails
						this.logger.warn(`Failed to rehash password for user ${user.id}: ${rehashError.message}`);
					}
				}
				// Fetch employee record
				let employee = null;
				let isEmployeeValid = true;
				try {
					employee = await this.employeeService.findOneByUserId(user.id);
					// If employee exists, check if it's active and not archived
					if (employee) {
						isEmployeeValid = employee.isActive && !employee.isArchived;
					}
				} catch (employeeError) {
					if (employeeError instanceof NotFoundException) {
						// missing employee is okay
						employee = null;
						isEmployeeValid = true;
					} else {
						// real errors should still bubble up
						throw employeeError;
					}
				}
				// `findOneByUserId` reads ACTIVE employee records only, so the check above never sees a
				// deactivated employee: it reads as "no employee". Judge the account on all of its records,
				// and skip a deactivated employee here so another account with these credentials can still
				// be chosen (`getJwtAccessToken` would refuse this one anyway).
				if (isEmployeeValid && (await this.isDeactivatedEmployeeUser(user.id))) {
					isEmployeeValid = false;
				}
				// Only add to validations if both password and employee status are valid
				if (isEmployeeValid) {
					userValidations.push({ user, employee });
				}
			}

			// If no valid users are found after validation, throw an error
			if (userValidations.length === 0) {
				throw new UnauthorizedException();
			}

			// Select the most recently updated user (already sorted by updatedAt DESC)
			const { user: selectedUser, employee } = userValidations[0];

			// Two-factor authentication on: the password was right, and the session waits for a code
			// (`POST /auth/two-factor/verify`), which issues it as a workspace sign-in for this user would.
			if (await this.asksForTwoFactorCode(selectedUser.id)) {
				await attempt.succeed();
				throw twoFactorRequiredFor({
					userId: selectedUser.id,
					email: selectedUser.email,
					tenantId: selectedUser.tenantId ?? null,
					lastOrganizationId: employee?.organizationId
				});
			}

			// Determine organization context for tokens. The stored organization counts only while the user is
			// still a member of it; a stale one is replaced (see `resolveStoredOrganizationId`).
			let organizationId = employee?.organizationId || (await this.resolveStoredOrganizationId(selectedUser));

			// A non-employee user whose preference was never persisted (e.g. a freshly seeded
			// super admin) has neither source, and a token without an organization claim fails
			// every consumer of `RequestContext.currentOrganizationId()`. Fall back to the user's
			// first active organization membership and persist it so subsequent logins skip the
			// extra lookup. Best-effort: an unresolvable membership issues the token exactly as
			// before.
			if (!organizationId) {
				organizationId = await this.resolveDefaultOrganizationId(selectedUser.id, selectedUser.tenantId);
				if (organizationId) {
					await this.userService.setLastOrganizationAndTeam(selectedUser.id, organizationId);
				}
			}

			// Generate both access and refresh tokens concurrently
			const [access_token, refresh_token] = await Promise.all([
				this.getJwtAccessToken(selectedUser, organizationId),
				this.getJwtRefreshToken(selectedUser, organizationId)
			]);

			// Update user's refresh token and last login timestamp concurrently
			await Promise.all([
				this.userService.setCurrentRefreshToken(refresh_token, selectedUser.id),
				this.userService.setUserLastLoginTimestamp(selectedUser.id)
			]);

			// Credentials were good: forget the streak that preceded them.
			await attempt.succeed();

			const twoFactorSetupRequired = await this.isTwoFactorSetupRequired(selectedUser, organizationId);

			return {
				user: new User({
					...selectedUser,
					...(employee && { employee })
				}),
				token: access_token,
				refresh_token: refresh_token,
				...(twoFactorSetupRequired && { twoFactorSetupRequired })
			};
		} catch (error) {
			// The password was right and the session waits for a two-factor code: the answer says so.
			if (error instanceof TwoFactorRequiredException) {
				throw error;
			}
			// Log the error with a timestamp and the error message for debugging
			this.logger.error(`Login failed at ${new Date().toISOString()}: ${error.message}`);
			// Every rejection of the credentials themselves is raised above as UnauthorizedException, and
			// only those count against the account. Anything else (a database or token-signing error) says
			// nothing about the password, and counting it would let an outage lock real users out.
			if (error instanceof UnauthorizedException) {
				await attempt.fail();
			} else {
				await attempt.release();
			}
			throw new UnauthorizedException();
		}
	}

	/**
	 * Mints the token an embed credential is exchanged for (`embed/`): an ordinary access token, judged like every
	 * sign-in's, for the member's user in the credential's organization, carrying the claims that hold it to the timer
	 * (`EmbedSessionGuard`), living only until `expiresAt`, with no refresh token. A person's sign-in from an allowed
	 * site mints the same token, with its site grant (`grantId`) in place of a credential.
	 *
	 * @returns The signed access token.
	 */
	public async issueEmbedSession(input: {
		userId: ID;
		tenantId: ID;
		organizationId: ID;
		credentialId: ID;
		employeeId: ID;
		origin?: string;
		clientId?: ID | null;
		grantId?: ID;
		expiresAt: Date;
	}): Promise<string> {
		const { userId, tenantId, organizationId, credentialId, employeeId, origin, clientId, grantId, expiresAt } =
			input;
		return await this.getJwtAccessToken(
			{ id: userId, tenantId },
			organizationId,
			{
				embedCredentialId: credentialId,
				embedEmployeeId: employeeId,
				embedOrigin: origin,
				embedClientId: clientId ?? undefined,
				embedGrantId: grantId
			},
			expiresAt
		);
	}

	/**
	 * Mints the access token a personal API token is exchanged for (`auth/user-api-token`).
	 *
	 * It goes through `getJwtAccessToken` like every sign-in, so the token is an ordinary one, and it holds the API
	 * token's owner to what a sign-in holds them to, every time: an account that is no longer active, archived or deleted
	 * gets nothing, and neither does a deactivated employee. It carries the claim that marks an API token session, lives
	 * only until `expiresAt`, and comes with no refresh token, so nothing about the user's own sessions changes.
	 *
	 * The organization is the one asked for when the user is an active member of it and was not ended there, else the
	 * one the user works in (the rule a token refresh applies), else an organization where they are an active employee,
	 * else their first active membership.
	 *
	 * @param input The owner of the API token, the API token's id, the organization asked for, and the expiry.
	 * @returns The signed access token.
	 * @throws UnauthorizedException when any of that does not hold.
	 */
	public async issueUserApiTokenSession(input: {
		userId: ID;
		tenantId: ID;
		apiTokenId: ID;
		organizationId?: ID;
		expiresAt: Date;
	}): Promise<string> {
		const { userId, tenantId, apiTokenId, organizationId: requested, expiresAt } = input;

		const where = { id: userId, tenantId, isActive: true, isArchived: false };
		let user: User;
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const parsed = parseTypeORMFindToMikroOrm<User>({ where });
				user = (await this.mikroOrmUserRepository.findOne(parsed.where, parsed.mikroOptions)) as User;
				break;
			}
			case MultiORMEnum.TypeORM:
				user = await this.typeOrmUserRepository.findOne({ where });
				break;
			default:
				throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
		}
		if (!user) {
			throw new UnauthorizedException();
		}

		const options = {
			where: { userId, tenantId },
			select: { id: true, organizationId: true, isActive: true, isArchived: true }
		};
		let employees: Pick<Employee, 'organizationId' | 'isActive' | 'isArchived'>[];
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const { where: employeeWhere, mikroOptions } = parseTypeORMFindToMikroOrm<Employee>(options);
				employees = (await this.mikroOrmEmployeeRepository.find(employeeWhere, mikroOptions)) as Employee[];
				break;
			}
			case MultiORMEnum.TypeORM:
				employees = await this.typeOrmEmployeeRepository.find(options);
				break;
			default:
				throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
		}

		const endedIn = (organizationId: ID): boolean =>
			employees.some(
				(employee) => employee.organizationId === organizationId && !(employee.isActive && !employee.isArchived)
			);

		let organizationId: ID | null | undefined;
		if (requested) {
			// The service's own check, not this class's: that one reads a failed lookup as "not a member", and a database
			// that cannot be reached is a 503 here, so that a client keeps a good token.
			if (endedIn(requested) || !(await this.userService.hasActiveOrganizationMembership(userId, requested, tenantId))) {
				throw new UnauthorizedException();
			}
			organizationId = requested;
		} else {
			organizationId = await this.resolveStoredOrganizationId(user, tenantId);
			if (!organizationId || endedIn(organizationId)) {
				organizationId =
					employees.find((employee) => employee.isActive && !employee.isArchived)?.organizationId ??
					(await this.resolveDefaultOrganizationId(userId, tenantId));
			}
		}

		// The rest of the judgement (the account and the deactivated employee) is the mint's own, as for every sign-in.
		return await this.getJwtAccessToken(
			{ id: userId, tenantId },
			organizationId ?? undefined,
			{ apiTokenId },
			expiresAt
		);
	}

	/**
	 * Last-resort organization scope for a token: the user's first active `UserOrganization`
	 * membership.
	 *
	 * Only consulted when both `employee.organizationId` and `user.lastOrganizationId` are null
	 * (a non-employee user — e.g. a freshly seeded super admin — whose preference was never
	 * persisted), so the common login paths never pay for the extra query. Runs outside an
	 * authenticated request context, which is why the tenant is pinned explicitly in the `where`.
	 * Defensive by contract: any lookup failure resolves to null and the token is issued without
	 * an organization claim, exactly as it was before this fallback existed.
	 *
	 * @param userId The user to resolve a membership for.
	 * @param tenantId The tenant the membership must belong to.
	 * @returns The organization id of the user's first active membership, or null.
	 */
	private async resolveDefaultOrganizationId(userId: ID, tenantId: ID): Promise<ID | null> {
		try {
			const userOrganization = await this.userOrganizationService.findOneByOptions({
				where: { userId, tenantId, isActive: true, isArchived: false },
				order: { createdAt: 'ASC' }
			});
			return userOrganization?.organizationId ?? null;
		} catch {
			// `findOneByOptions` throws when no membership exists — no membership, no claim.
			return null;
		}
	}

	/**
	 * Whether `userId` holds an active, non-archived membership of `organizationId` —
	 * the same criteria `switchOrganization` enforces before scoping a token.
	 *
	 * Used to vet a CLIENT-REQUESTED organization before it may become the token's
	 * `organizationId` claim: the server-persisted preferences never pass through here.
	 *
	 * @param userId The user whose membership is checked.
	 * @param organizationId The requested organization.
	 * @param tenantId The tenant the membership must belong to.
	 * @returns True when an active membership backs the request.
	 */
	private async hasActiveOrganizationMembership(userId: ID, organizationId: ID, tenantId: ID): Promise<boolean> {
		try {
			const membership = await this.userOrganizationService.findOneByOptions({
				where: { userId, organizationId, tenantId, isActive: true, isArchived: false }
			});
			return !!membership;
		} catch {
			// `findOneByOptions` throws when no membership exists.
			return false;
		}
	}

	/**
	 * The organization stored on the user (`lastOrganizationId`), vetted before a new token is scoped to it.
	 *
	 * The stored organization is where the user last worked, not a grant: the membership behind it may since have
	 * been removed, deactivated or archived. `JwtStrategy` refuses a token that names such an organization on every
	 * request, and sign-in and token refresh kept reading the same stored value, so that user could not get back in.
	 * The stored organization therefore scopes a new token only while the user is still an active, non-archived
	 * member of it (the rule `switchOrganization` and `JwtStrategy` apply). A stale one is replaced by the user's
	 * first active membership of the tenant, or cleared when there is none, both on `user` and in the database.
	 *
	 * A membership lookup that fails keeps the stored organization, as before this check: an outage never clears a
	 * valid one, and the token it gives is judged by `JwtStrategy` as any other.
	 *
	 * @param user The user the token is minted for; its `lastOrganizationId` is replaced when stale.
	 * @param tenantId The tenant the membership must belong to: the user's own unless given.
	 * @returns The stored organization while it is an active membership; its replacement when it is stale; null when
	 * nothing is stored, or it is stale and the user has no active membership left.
	 */
	private async resolveStoredOrganizationId(user: IUser, tenantId: ID = user.tenantId): Promise<ID | null> {
		const storedOrganizationId = user.lastOrganizationId || null;
		if (!storedOrganizationId) {
			return null;
		}

		let organizationId: ID | null;
		try {
			if (await this.userService.hasActiveOrganizationMembership(user.id, storedOrganizationId, tenantId)) {
				return storedOrganizationId;
			}
			organizationId = await this.userService.findFirstActiveOrganizationId(user.id, tenantId);
		} catch (error) {
			this.logger.warn(`Could not check the stored organization of user ${user.id}: ${error?.message}`);
			return storedOrganizationId;
		}

		this.logger.log(
			`User ${user.id} is no longer a member of stored organization ${storedOrganizationId}; ` +
				`using ${organizationId ?? 'no organization'} instead`
		);

		user.lastOrganizationId = organizationId;
		try {
			await this.userService.replaceStaleLastOrganization(user.id, storedOrganizationId, organizationId);
		} catch (error) {
			// The token is still scoped correctly; the next sign-in finds the stale value again and retries.
			this.logger.warn(`Could not replace the stale organization of user ${user.id}: ${error?.message}`);
		}
		return organizationId;
	}

	/**
	 * The organization a token refresh scopes the new tokens to: the one the refresh token was minted for, so a refresh
	 * keeps the client in the organization it works in.
	 *
	 * `POST /auth/switch-organization` stores the organization switched to on the user, for the whole account: it is
	 * where the next sign-in starts. A refresh used to scope its tokens to that stored organization, so a switch made in
	 * one client moved every other client of the account at its next refresh (ever-co/ever-gauzy#11827).
	 *
	 * The refresh token's organization counts only while the user is still an active, non-archived member of it (the
	 * rule `switchOrganization` and `JwtStrategy` apply). A refresh token that names no organization (minted without
	 * one, or before organizations were in its payload), or one the user is no longer a member of, falls back to the
	 * stored organization, vetted as before (see `resolveStoredOrganizationId`). A membership lookup that fails keeps the
	 * refresh token's organization, as it keeps a stored one: `JwtStrategy` judges the token on every request.
	 *
	 * @param user The user being refreshed, with the organization of the refresh token `JwtRefreshTokenStrategy`
	 * verified (`refreshTokenOrganizationId`).
	 * @returns The refresh token's organization while it is an active membership; otherwise what
	 * `resolveStoredOrganizationId` returns.
	 */
	private async resolveRefreshOrganizationId(user: IAuthenticatedUser): Promise<ID | null> {
		const organizationId = user.refreshTokenOrganizationId || null;

		// A refresh token that names the stored organization, the common case, takes the path it always took: the stored
		// organization is checked once, and replaced when stale.
		if (!organizationId || organizationId === user.lastOrganizationId) {
			return this.resolveStoredOrganizationId(user);
		}

		try {
			if (await this.userService.hasActiveOrganizationMembership(user.id, organizationId, user.tenantId)) {
				return organizationId;
			}
		} catch (error) {
			this.logger.warn(`Could not check the refresh token organization of user ${user.id}: ${error?.message}`);
			return organizationId;
		}

		this.logger.log(
			`User ${user.id} is no longer a member of refresh token organization ${organizationId}; ` +
				'using the stored organization instead'
		);
		return this.resolveStoredOrganizationId(user);
	}

	/**
	 * Whether the user is a deactivated employee, who cannot sign in: they have employee records and none
	 * of them is active and unarchived (see `isDeactivatedEmployee`). A user with no employee record, and
	 * an employee still active in another organization, is not one.
	 *
	 * Every record counts (inactive and archived ones, in every organization), so the rows are read
	 * straight from the repository. `EmployeeService.findOneByUserId` cannot answer this: it reads active
	 * records only, so a deactivated employee reads as "no employee", and it scopes to the request's tenant
	 * and organization, which the public sign-in routes do not have.
	 *
	 * A failed lookup throws: the callers refuse the sign-in rather than let it through unjudged.
	 *
	 * @param userId The user to judge.
	 * @returns True when the user has employee records and all of them are inactive or archived.
	 */
	private async isDeactivatedEmployeeUser(userId: ID): Promise<boolean> {
		return isDeactivatedEmployee(await this.findEmployeeRecordsOfUser(userId));
	}

	/**
	 * Every employee record of a user, inactive and archived ones included, in every organization, with what the
	 * sign-in rules judge: whether it is active, archived, or a member without an account. Read straight from the
	 * repository for the reasons given on `isDeactivatedEmployeeUser`. A failed lookup throws.
	 *
	 * @param userId The user whose records are read.
	 * @returns The records.
	 */
	private async findEmployeeRecordsOfUser(
		userId: ID
	): Promise<Pick<Employee, 'isActive' | 'isArchived' | 'isPlaceholder'>[]> {
		const options = {
			where: { userId },
			select: { id: true, isActive: true, isArchived: true, isPlaceholder: true }
		};

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const { where, mikroOptions } = parseTypeORMFindToMikroOrm<Employee>(options);
				return (await this.mikroOrmEmployeeRepository.find(where, mikroOptions)) as Employee[];
			}
			case MultiORMEnum.TypeORM:
				return await this.typeOrmEmployeeRepository.find(options);
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
	}

	/**
	 * Authenticate a user by email and password and return user workspaces.
	 *
	 * @param email - The user's email.
	 * @param password - The user's password.
	 * @returns A promise that resolves to a response with user workspaces.
	 * @throws UnauthorizedException if authentication fails.
	 */
	async signinWorkspacesByEmailPassword(
		input: IUserWorkspaceSigninInput,
		includeTeams: boolean
	): Promise<IUserSigninWorkspaceResponse> {
		const { email, password } = input;

		// Same per-account control as `login()`: this route verifies the very same password.
		const attempt = await this.loginAttemptService.begin(LoginAttemptScope.PASSWORD, email);

		/** Fetching users matching the query */
		let allUsers: IUser[];
		try {
			const found = await this.userService.find({
				where: [
					{
						email,
						isActive: true,
						isArchived: false,
						hash: Not(IsNull())
					}
				],
				relations: { tenant: true },
				order: { createdAt: 'DESC' }
			});
			// As in `login`: failed attempts are counted per address
			allUsers = accountsOfAddress(found, email);
		} catch (error) {
			// No verdict on the password: give the slot back rather than counting a failure.
			await attempt.release();
			throw error;
		}

		// Filter users based on password match using async verification
		const validatedUsers: IUser[] = [];
		for (const user of allUsers) {
			try {
				const isValid = await this.passwordHashService.verify(password, user.hash);
				if (isValid) {
					validatedUsers.push(user);

					// Progressive password hash migration
					if (this.passwordHashService.needsRehash(user.hash)) {
						try {
							const newHash = await this.passwordHashService.hash(password);
							await this.userService.changePassword(user.id, newHash);
							// The workspace token issued below names the password as it is stored now
							user.hash = newHash;
						} catch (rehashError) {
							this.logger.warn(`Failed to rehash password for user ${user.id}: ${rehashError.message}`);
						}
					}
				}
			} catch (error) {
				// Continue to next user if verification fails
				continue;
			}
		}

		let users = validatedUsers;

		if (users.length === 0) {
			await attempt.fail();
			throw new UnauthorizedException();
		}

		await attempt.succeed();

		const code = generateAlphaNumericCode();
		const codeExpireAt = moment().add(environment.MAGIC_CODE_EXPIRATION_TIME, 'seconds').toDate();

		// Update all users with a single query
		const ids = users.map((user: IUser) => user.id);

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmUserRepository.nativeUpdate(
					{ id: { $in: ids }, email, isActive: true, isArchived: false },
					{ code, codeExpireAt }
				);
				break;
			case MultiORMEnum.TypeORM:
				await this.typeOrmUserRepository.update(
					{ id: In(ids), email, isActive: true, isArchived: false },
					{ code, codeExpireAt }
				);
				break;
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}

		// Determining the response based on the number of matching users. The password of an account whose address is
		// confirmed says the same person holds the others that take it.
		const response: IUserSigninWorkspaceResponse = await this.createUserSigninWorkspaceResponse({
			users,
			code,
			email,
			includeTeams,
			holdsAddress: users.some((user: IUser) => holdsProvenAddress(user))
		});

		if (response.total_workspaces > 0) {
			// Invalidate the code immediately after successful validation.
			// The signed JWT workspace tokens are the proof of auth from here on.
			await this.userService.invalidateMagicCode(email, code);

			return response;
		} else {
			this.logger.warn('Signin workspace failed: no matching workspaces found');
			throw new UnauthorizedException();
		}
	}

	/**
	 * Verify OAuth token when signin with social media from Ever Teams
	 *
	 * The token must have been issued to one of OUR OAuth clients (audience check) and carry a
	 * provider-verified email; anything else is a generic 401 (GHSA-58x4-7mw9-gmqg). See
	 * `verifySocialAccessToken` for the per-provider checks.
	 *
	 * @param provider The provider used with user for signin
	 * @param token The token generated by OAuth provider from Ever Teams frontend
	 * @returns A promise resolved by the provider name, the account ID and the verified email
	 * @throws UnauthorizedException when the token cannot be verified
	 */
	private async verifyOAuthToken(provider: ProviderEnum, token: string): Promise<IVerifiedSocialIdentity> {
		return await verifySocialAccessToken(this.httpService, provider, token);
	}

	/**
	 * Find the active users that own a provider-verified email.
	 *
	 * The email is matched as normalised (lowercased) and as the provider returned it, because
	 * stored emails keep the case they were registered with.
	 */
	private async findActiveUsersBySocialEmail(identity: IVerifiedSocialIdentity): Promise<IUser[]> {
		const emails = Array.from(new Set([identity?.email, identity?.rawEmail].filter(isNonEmptyString)));

		// Never let an empty email reach the query: an undefined `where` value is dropped by the
		// ORM and the lookup would match EVERY user (GHSA-58x4-7mw9-gmqg).
		if (emails.length === 0) {
			throw new UnauthorizedException(SOCIAL_AUTH_FAILED_MESSAGE);
		}

		const users = await this.userService.find({
			where: emails.map((email) => ({ email, isActive: true, isArchived: false })),
			relations: { tenant: true },
			order: { createdAt: 'DESC' }
		});
		return accountsOfAddress(users, emails[0]);
	}

	/**
	 * Link a provider account to each of the given users that is not linked to it yet. The link
	 * is saved with the USER's tenant: these are public routes with no request tenant.
	 */
	private async linkSocialAccountToUsers(
		identity: IVerifiedSocialIdentity,
		users: IUser[]
	): Promise<ISocialAccount[]> {
		return await Promise.all(
			users.map((user: IUser) =>
				this.socialAccountService.linkSocialAccountToUser({
					provider: identity.provider,
					providerAccountId: identity.id,
					user
				})
			)
		);
	}

	/**
	 * Check if any user with the given provider infos exists
	 * This function is used to facilitate the GauzyAdapter in Ever Teams try to create new Users or only signin them

	 * @param input An object that contains the provider name and the provider Account ID
	 * @returns A promise that resolves to a boolean specifying if the user exists or not
	 */
	async socialSignupCheckIfUserExistsBySocial(input: ISocialAccountBase): Promise<ISocialAccountExistUser> {
		const user = await this.socialAccountService.findUserBySocialId(input);
		if (!user) return { isUserExists: false };
		return { isUserExists: true };
	}

	/**
	 * Authenticate a user by email from social media and return user workspaces.
	 *
	 * @param input - The provider name and the provider access token.
	 * @param includeTeams - Flag to include teams in the response.
	 * @returns A promise that resolves to a response with user workspaces.
	 * @throws UnauthorizedException if authentication fails.
	 */
	async signinWorkspacesByEmailSocial(
		input: ISocialAccountLogin,
		includeTeams: boolean
	): Promise<IUserSigninWorkspaceResponse> {
		const { provider: inputProvider, token } = input;

		// Audience-verified AND email-verified, or a generic 401.
		const identity = await this.verifyOAuthToken(inputProvider, token);

		// Defense in depth: `verifyOAuthToken` already guarantees both. An absent value here would be
		// dropped from the `where` clauses below and match every user / every link.
		if (!identity?.email || !identity?.id) {
			throw new UnauthorizedException(SOCIAL_AUTH_FAILED_MESSAGE);
		}

		const { email, id: providerAccountId, provider } = identity;
		const socialAccount = await this.socialAccountService.findAccountByProvider({ provider, providerAccountId });

		/** Fetching users matching the query */
		const activeUsers = await this.findActiveUsersBySocialEmail(identity);

		// Owner decision 5: only an account that has confirmed the address itself matches. An unconfirmed one may
		// have been registered by anyone (`POST /auth/register` takes any address), and signing the address's owner in
		// to it put them in a workspace whose password someone else holds. Every match is listed: the caller shows
		// the workspace picker, as after a password sign-in.
		const users = socialSigninRequiresVerifiedAccount()
			? activeUsers.filter((user: IUser) => !!user.emailVerifiedAt)
			: activeUsers;

		if (users.length === 0) {
			// Holding a provider token for the address, the caller owns it: telling them their account still has to
			// confirm it reveals nothing they could not learn by signing in with the e-mail code.
			throw new UnauthorizedException(
				activeUsers.length > 0 ? SOCIAL_SIGNIN_UNCONFIRMED_ACCOUNT_MESSAGE : undefined
			);
		}

		// First social sign-in: link the provider account to the users that own the verified email.
		// Safe only because the token was issued to one of our clients and the email is verified.
		if (!socialAccount) {
			await this.linkSocialAccountToUsers(identity, users);
		}

		const code = generateAlphaNumericCode();
		const codeExpireAt = moment().add(environment.MAGIC_CODE_EXPIRATION_TIME, 'seconds').toDate();

		// Update all users with a single query
		const ids = users.map((user: IUser) => user.id);

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmUserRepository.nativeUpdate(
					{ id: { $in: ids }, isActive: true, isArchived: false },
					{ code, codeExpireAt }
				);
				break;
			case MultiORMEnum.TypeORM:
				await this.typeOrmUserRepository.update(
					{ id: In(ids), isActive: true, isArchived: false },
					{ code, codeExpireAt }
				);
				break;
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}

		// Determining the response based on the number of matching users
		const response: IUserSigninWorkspaceResponse = await this.createUserSigninWorkspaceResponse({
			users,
			code,
			email,
			includeTeams,
			holdsAddress: true
		});

		if (response.total_workspaces > 0) {
			return response;
		} else {
			this.logger.warn('Social signin workspace failed: no matching workspaces found');
			throw new UnauthorizedException();
		}
	}

	/**
	 * This method links a user to an oAuth account when signin/signup with a social media provider
	 *
	 * The route is public (Ever Teams calls it right after sign-up), so the provider token is the
	 * only credential: it goes through the same audience + verified-email check as sign-in, and the
	 * account is linked only to users that own that verified email (GHSA-58x4-7mw9-gmqg).
	 *
	 * @param input The body request that contains the token to be verified and the provider name
	 * @returns A promise that resolved with  an account creation
	 */
	async linkUserToSocialAccount(input: ISocialAccountLogin): Promise<ISocialAccount> {
		const { provider: inputProvider, token } = input;

		// A failed verification stays a 401: it must not be reported as "user not found".
		const identity = await this.verifyOAuthToken(inputProvider, token);
		if (!identity?.email || !identity?.id) {
			throw new UnauthorizedException(SOCIAL_AUTH_FAILED_MESSAGE);
		}

		try {
			const users = await this.findActiveUsersBySocialEmail(identity);
			if (users.length === 0) {
				throw new BadRequestException('User for these credentials could not be found');
			}

			// Most recent first: during an Ever Teams sign-up that is the account just registered.
			const [account] = await this.linkSocialAccountToUsers(identity, users);
			return account;
		} catch (error) {
			throw new BadRequestException('User for these credentials could not be found');
		}
	}

	/**
	 * Generate a workspace sign-in token for the given user.
	 *
	 * The token is purpose-typed: `workspaceSigninVerifyToken` accepts nothing else, so no other
	 * JWT_SECRET-signed token (invite, appointment, password reset, ...) can be exchanged for an
	 * access token (GHSA-28wv-vrxj-rp4q).
	 *
	 * @param user - The user object for which to generate the token.
	 * @param code - The code of the sign-in.
	 * @param holdsAddress - Whether the person proved they hold the address (see session-address-proof.ts).
	 * @returns The JWT token as a string.
	 */
	private generateToken(user: IUser, code: string, holdsAddress = false): string {
		return signPurposeToken(
			TokenPurposeEnum.WORKSPACE_SIGNIN,
			{
				userId: user.id,
				email: user.email,
				tenantId: user.tenant ? user.tenantId : null,
				code,
				passwordFingerprint: passwordFingerprintOf(user),
				...(holdsAddress && { holdsAddress })
			},
			{ expiresIn: `${environment.JWT_TOKEN_EXPIRATION_TIME}s` }
		);
	}

	/**
	 * Initiates the process to request a password reset.
	 *
	 * @param request - The reset password request object containing the email address.
	 * @param languageCode - The language code used for email communication.
	 * @param originUrl - Optional parameter representing the origin URL of the request.
	 * @returns A Promise that resolves to a boolean indicating the success of the password reset request
	 *          or throws a BadRequestException in case of failure.
	 */
	async requestResetPassword(
		request: IResetPasswordRequest,
		languageCode: LanguagesEnum,
		originUrl?: string
	): Promise<boolean | BadRequestException> {
		try {
			const { email } = request;

			// Fetch users with specific criteria, keeping only the accounts whose password may be reset by e-mail:
			// with ADMIN_PASSWORD_RESET=false, an Admin or Super Admin account gets no link.
			const accounts = accountsOfAddress(await this.fetchUsers(email), email);
			const users = accounts.filter((user: IUser) => canResetPasswordByEmail(user));

			if (users.length < accounts.length) {
				this.logger.log(
					`Password reset link withheld from ${accounts.length - users.length} Admin/Super Admin ` +
						`account(s): ADMIN_PASSWORD_RESET is false.`
				);
			}

			// If no users found (or none may reset by e-mail), silently succeed to prevent user enumeration:
			// the answer is the same as for an address that has no account.
			if (users.length === 0) {
				return true;
			}

			// Initialize an array to store reset links along with tenant and user information
			const tenantUsersMap: { resetLink: string; tenant?: ITenant; user: IUser }[] = [];

			// The page every link of this request opens
			const baseURL = this.resetPasswordPage(request.appResetPasswordUrl);

			// Iterate through users and generate reset links
			for await (const user of users) {
				const { email, tenantId } = user;

				// Generate a dedicated password-reset token (NOT a full access token)
				const token = signPurposeToken(
					TokenPurposeEnum.PASSWORD_RESET,
					{
						id: user.id,
						tenantId: tenantId || null
					},
					{ expiresIn: '10m' } // Short-lived: 10 minutes
				);

				// Proceed if a valid token and email are obtained
				if (!!token && !!email) {
					try {
						// Invalidate all existing password-reset records for this user/email/tenant
						const deleteWhere = { email, ...(tenantId ? { tenantId } : {}) };
						switch (this.ormType) {
							case MultiORMEnum.MikroORM:
								await this.mikroOrmPasswordResetRepository.nativeDelete(deleteWhere);
								break;
							case MultiORMEnum.TypeORM:
								await this.typeOrmPasswordResetRepository.delete(deleteWhere);
								break;
							default:
								throw new Error(`ORM type not implemented: ${this.ormType}`);
						}

						// Create a new password reset request and generate a reset link
						await this.commandBus.execute(
							new PasswordResetCreateCommand({
								email,
								tenantId,
								token
							})
						);

						// Generate the reset link using the helper function
						const resetLink = this.generateResetLink(baseURL, token, email, tenantId);

						// Add the reset link, tenant, and user to the tenantUsersMap array
						tenantUsersMap.push({ resetLink, tenant: user.tenant ?? undefined, user });
					} catch (error) {
						throw new BadRequestException('Forgot password request failed!');
					}
				}
			}

			// If there is only one user, send a password reset email
			if (users.length === 1) {
				const [user] = users;
				const [tenantUserMap] = tenantUsersMap;

				if (tenantUserMap) {
					const { resetLink } = tenantUserMap;
					this.emailService.requestPassword(user, resetLink, languageCode, originUrl);
				}
			} else {
				// If multiple users are found, send a multi-tenant password reset email
				this.emailService.multiTenantResetPassword(users[0].email, tenantUsersMap, languageCode, originUrl);
			}

			// Return success status
			return true;
		} catch (error) {
			// Throw a BadRequestException in case of failure
			throw new BadRequestException('Forgot password request failed!');
		}
	}

	/**
	 * The page the link of the password reset email opens.
	 *
	 * A client app may ask for its own page (`appResetPasswordUrl`), as it does for the sign-in code
	 * email: that is how Ever Teams opens its own page. The link carries the reset token, so the page
	 * is used only on an origin this deployment serves (see email-link-origin.ts). Anything else gets
	 * the Gauzy app's page, and the answer to the caller does not change.
	 *
	 * @param requested The page the caller asked for, if any.
	 * @returns The page to build the reset links on.
	 */
	private resetPasswordPage(requested: unknown): string {
		const ownPage = `${environment.clientBaseUrl}/#/auth/reset-password`;
		if (requested === undefined || requested === null || requested === '') {
			return ownPage;
		}

		// The link carries a token that sets the account's password: only an origin the deployment lists, even where
		// EMAIL_LINK_ALLOWED_ORIGINS=* switches the check off for the other emailed links.
		const isListed = isAllowedEmailLink(requested, allowedEmailLinkOrigins());
		const page = isListed ? allowedEmailLink(requested) : null;
		if (!page) {
			warnRejectedEmailLink(this.logger, 'the password reset email')(
				'appResetPasswordUrl',
				emailLinkOrigin(requested)
			);
			return ownPage;
		}
		return page;
	}

	/**
	 * Generates a password reset link.
	 *
	 * @param baseURL The base URL for the reset password page.
	 * @param token The token generated for the password reset.
	 * @param email The email of the user.
	 * @param tenantId The tenant ID (optional).
	 * @returns The password reset link.
	 */
	generateResetLink(baseURL: string, token: string, email: string, tenantId?: ID): string {
		// Initialize an object to store query parameters
		const params: { [key: string]: string | ID } = { token, email };

		// Add tenantId to the reset link only if it's available
		if (tenantId) {
			params['tenantId'] = tenantId;
		}

		// Convert query params object to a string
		const queryString = buildQueryString(params);

		// A hash-routed page (`/#/auth/reset-password`, the Gauzy app's) reads its parameters from the route after
		// `#`; any other page from its own query, which comes before a fragment it may carry.
		const hashAt = baseURL.indexOf('#');
		const fragment = hashAt === -1 ? '' : baseURL.slice(hashAt);
		if (fragment.startsWith('#/') || fragment.startsWith('#!/')) {
			return `${baseURL}${fragment.includes('?') ? '&' : '?'}${queryString}`;
		}
		const page = hashAt === -1 ? baseURL : baseURL.slice(0, hashAt);
		return `${page}${page.includes('?') ? '&' : '?'}${queryString}${fragment}`;
	}

	/**
	 * Fetch users from the repository based on specific criteria.
	 *
	 * @param {string} email - The user's email address.
	 * @returns {Promise<User[]>} A Promise that resolves to an array of User objects.
	 */
	async fetchUsers(email: IUserEmailInput['email']): Promise<IUser[]> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const { where, mikroOptions } = parseTypeORMFindToMikroOrm<User>({
					where: { email, isActive: true, isArchived: false },
					relations: { tenant: true, role: true }
				});
				return (await this.mikroOrmUserRepository.find(where, mikroOptions)) as User[];
			}
			case MultiORMEnum.TypeORM:
				return await this.typeOrmUserRepository.find({
					where: { email, isActive: true, isArchived: false },
					relations: { tenant: true, role: true }
				});
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
	}

	/**
	 * Atomically consumes a password-reset record, enforcing single use.
	 *
	 * The record is claimed with one conditional DELETE keyed on its primary key.
	 * Whichever concurrent request wins the row lock deletes it and sees
	 * `affected === 1`; every other request finds the row already gone and sees
	 * `affected === 0`. Because the claim and the check are the same statement,
	 * there is no window between them for a second request to slip through.
	 *
	 * This has to be a single statement rather than a lock-then-act pair:
	 * `SELECT ... FOR UPDATE` throws `LockNotSupportedOnGivenDriverError` on
	 * better-sqlite3 under TypeORM, and knex silently drops the lock clause for
	 * sqlite under MikroORM — so pessimistic locking is not portable across the
	 * databases we support, and better-sqlite3 is the default `DB_TYPE`.
	 *
	 * `affected` is a real row count on every driver reachable here (postgres
	 * `rowCount`, mysql `affectedRows`, better-sqlite3 `changes`; MongoDB is
	 * rejected at config time), so treating anything other than 1 as a lost race
	 * fails closed.
	 *
	 * @param record - The password reset record to consume.
	 * @returns `true` if this call claimed the record, `false` if it was already used.
	 */
	private async consumePasswordResetToken(record: IPasswordReset): Promise<boolean> {
		// `id` is optional on IPasswordReset. A loaded record always has one, but an undefined value
		// would widen the criteria and delete every row in the table, so refuse rather than risk it.
		if (!record?.id) {
			return false;
		}

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const affected = await this.mikroOrmPasswordResetRepository.nativeDelete(
					passwordResetConsumeWhere(record.id) as any
				);
				return affected === 1;
			}
			case MultiORMEnum.TypeORM: {
				const { affected } = await this.typeOrmPasswordResetRepository.delete(
					passwordResetConsumeWhere(record.id)
				);
				return affected === 1;
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
	}

	/**
	 * Records that the owner of an address holds it, after they used the password reset link sent there.
	 *
	 * The link went to the address of the reset record, and the confirmation is written only while the account still
	 * holds that one. The password is reset by then, so a failure here is logged and the reset stands.
	 *
	 * @param user - The account, as read before the reset.
	 * @param email - The address the link was sent to.
	 */
	private async recordAddressProvenByReset(user: IUser, email: string): Promise<void> {
		// Without the address, the confirmation would be written for whichever one the account holds
		if (!email || holdsProvenAddress(user)) {
			return;
		}
		try {
			await this.userService.markEmailAsVerified(user.id, email);
		} catch (error) {
			this.logger.warn(
				`Could not record the e-mail confirmation of user ${user.id} after a password reset: ${error?.message}`
			);
		}
	}

	/**
	 * Resets the user's password based on a valid password reset token.
	 *
	 * @param request - The request object containing the new password and the reset token.
	 * @returns A boolean indicating whether the password reset was successful.
	 * @throws {BadRequestException} - If the password reset fails due to an invalid, expired or already-used token, or if there is an issue updating the password.
	 */
	async resetPassword(request: IChangePasswordRequest) {
		try {
			const { password, token } = request;

			// Validate the password reset token
			const record: IPasswordReset = await this.commandBus.execute(new PasswordResetGetCommand({ token }));

			if (record.expired) {
				throw new BadRequestException('Password Reset Failed: Token has expired.');
			}

			// Verify the token and extract user information: signature (HS256 only), expiry, the
			// dedicated password-reset purpose, and a non-empty `id`. The `id` requirement matters —
			// `findOneByIdString(undefined)` would widen the lookup instead of failing closed.
			const decoded = verifyPurposeToken<{ id: ID; tenantId: ID }>(token, TokenPurposeEnum.PASSWORD_RESET, {
				requiredClaims: ['id']
			});

			const { id, tenantId } = decoded;

			// Fetch the user by ID and tenant, with the role the ADMIN_PASSWORD_RESET check below reads
			const user = await this.userService.findOneByIdString(id, {
				where: { tenantId },
				relations: { tenant: true, role: true }
			});

			if (!user) {
				throw new NotFoundException('Password Reset Failed.');
			}

			// A link sent before the operator set ADMIN_PASSWORD_RESET=false, or to an account promoted since,
			// must not work for an Admin or Super Admin either. Refused before the token is consumed; the caller
			// sees the same generic failure as for any other refused token.
			if (!canResetPasswordByEmail(user)) {
				throw new ForbiddenException(
					'Password reset by e-mail is disabled for Admin and Super Admin accounts (ADMIN_PASSWORD_RESET=false).'
				);
			}

			// Claim the token BEFORE changing anything. The record was only read above, so up to
			// this point two requests carrying the same token are still running side by side; the
			// conditional delete is what picks a single winner. Doing it after changePassword — as
			// this flow used to — meant both requests passed validation and both reset the password,
			// with the last writer silently deciding the final credential.
			if (!(await this.consumePasswordResetToken(record))) {
				throw new BadRequestException('Password Reset Failed: Token has already been used.');
			}

			// Hash the new password using PasswordHashService and update it for the user (clearing the refresh-token
			// hash kept on the user row as well).
			const hash = await this.passwordHashService.hash(password);
			await this.userService.changePassword(user.id, hash, { endSessions: true });

			// Then sign out every session of the user, as "sign out the other sessions" does: each session's sign-out
			// marker, then its access and refresh tokens revoked, so that no session opened before the reset carries on,
			// neither by refreshing, nor by minting a new pair (switching organization), nor with an access token it
			// holds. Done after the new hash, so a sign-in with the old password just before it is signed out too. A
			// failure here fails the reset (the user asks for a new link) rather than leaving earlier sessions running.
			await this.userSessionService.signOutAllSessionsOf(user.id);

			await this.recordAddressProvenByReset(user, record.email);

			// Sweep up any other password-reset records for this user. The consumed record is already
			// gone; this only clears leftovers, so a failure here is not worth failing the reset over.
			try {
				const deleteWhere = { email: user.email, ...(tenantId ? { tenantId } : {}) };
				switch (this.ormType) {
					case MultiORMEnum.MikroORM:
						await this.mikroOrmPasswordResetRepository.nativeDelete(deleteWhere);
						break;
					case MultiORMEnum.TypeORM:
						await this.typeOrmPasswordResetRepository.delete(deleteWhere);
						break;
					default:
						throw new Error(`ORM type not implemented: ${this.ormType}`);
				}
			} catch (deleteError) {
				// Log but don't fail the password reset if cleanup fails
				this.logger.warn(
					`Failed to clean up password-reset records for ${user.email}: ${deleteError?.message}`
				);
			}

			return true;
		} catch (error) {
			this.logger.error(`Password reset failed: ${error?.message}`);
			throw new BadRequestException('Password Reset Failed.');
		}
	}

	/**
	 * Builds the Employee row that `featureAsEmployee` asks for, from fields this function OWNS.
	 *
	 * The registration input used to be spread wholesale (`create({ ...input, user, tenant… })`).
	 * `register()` is the shared sink for three public routes, so on the invite paths `input` IS the
	 * request body — and TypeORM's `repository.create()` copies every non-virtual column it finds on
	 * a plain object, the PRIMARY KEY included. A body of
	 * `{ featureAsEmployee: true, id: "<a victim's employee uuid>" }` therefore produced an entity
	 * carrying that id, and `save()` with a primary key present is an UPDATE: the victim's employee
	 * row was re-pointed at the attacker's brand-new user (and at the invite's tenant and
	 * organization), after which the issued JWT carried the victim's `employeeId`. The repository is
	 * a plain `Repository<Employee>`, so none of the tenant-aware create guards applied.
	 *
	 * Listing the fields costs nothing on the legitimate path: `RegisterUserDTO` whitelists
	 * `/auth/register` down to user / password / confirmPassword / organizationId / createdByUserId
	 * / featureAsEmployee / terms, and `createdByUserId` is the only one of those that is an
	 * Employee column at all.
	 *
	 * @param input The registration input.
	 * @param user The user row that was just created — the employee is always attached to THAT user.
	 * @param tenantId The trusted tenant.
	 * @param organizationId The trusted organization.
	 * @returns A payload that can only ever describe a new employee row.
	 */
	private buildEmployeeRegistrationPayload(
		input: IUserRegistrationInput,
		user: IUser,
		tenantId: ID,
		organizationId: ID
	): DeepPartial<Employee> {
		return {
			user,
			tenantId,
			tenant: { id: tenantId },
			organizationId,
			organization: { id: organizationId },
			// Already reduced to the authenticated caller (or deleted) in step 1.
			...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {})
		};
	}

	/**
	 * Refuses an employee entity that already names an existing row.
	 *
	 * Registration only ever CREATES. `save()` on an entity that carries a primary key is an UPDATE,
	 * so an id reaching this point means either a bug or a body field that found its way back into
	 * the payload — neither is something to silently write over somebody else's record.
	 *
	 * @param employee The entity about to be persisted.
	 */
	private assertEmployeeRowIsNew(employee: { id?: ID }): void {
		if (employee?.id) {
			throw new ForbiddenException('Registration cannot modify an existing employee record');
		}
	}

	/**
	 * Shared method involved in
	 * 1. Sign up
	 * 2. Addition of new user to organization
	 * 3. User invite accept scenario
	 *
	 * @param input
	 * @param languageCode
	 * @returns
	 */
	async register(
		input: IUserRegistrationInput & Partial<IAppIntegrationConfig>,
		languageCode: LanguagesEnum,
		onSaved?: (user: User) => void
	): Promise<User> {
		let tenant = input.user.tenant;
		const { organizationId } = input;

		// -1. This is a CREATION sink reachable from public routes (/auth/register, /invite/accept,
		// /invite/contact) whose bodies are attacker-controlled. Strip everything that identifies or
		// privileges an EXISTING account before the payload is spread into create()/save():
		// a body `user.id` would turn the save into an UPDATE of that row (account takeover), and
		// hash / verification / token columns must only ever be derived server-side.
		if (input.user) {
			const {
				id: _id,
				hash: _hash,
				emailVerifiedAt: _emailVerifiedAt,
				emailToken: _emailToken,
				code: _code,
				codeExpireAt: _codeExpireAt,
				refreshToken: _refreshToken,
				...safeUser
			} = input.user as any;
			input.user = safeUser;
		}

		// 0. Validate the terms acceptance BEFORE anything irreversible happens.
		//
		// The register form gates its submit button on a hard-required terms
		// checkbox, and until now the value went nowhere: no field on the DTO,
		// no column, no row. The invite-acceptance form had the identical
		// defect. Checking the claims here — ahead of user creation — means a
		// missing, malformed or unpublished claim rejects the registration
		// outright rather than leaving a half-created account behind. The check
		// is pure and synchronous (no storage, no clock, no network), so it is
		// cheap enough for the hot path.
		if (isNotEmpty(input.terms)) {
			this.termsAcceptanceService.assertClaimsArePublished(input.terms);
		}

		// 0.1 Keep the flat `roleId` column consistent with the `role` relation.
		//
		// Every privileged user-creation path funnels through here, and the entity carries both a
		// `role` relation and a `roleId` FK column that wins when the row is persisted. Callers that
		// resolve a trusted role server-side (invite accept, organization-contact accept, employee
		// create) set only `role`, so a caller-supplied `roleId` left in the spread below would
		// override it and escalate the new account. Where a trusted role object is present it is the
		// single source of truth; where it is absent, `roleId` has already been authorized upstream.
		if (input.user?.role?.id) {
			input.user.roleId = input.user.role.id;
		}

		// 1. If createdByUserId is provided, get the creating user and use their tenant — but only when
		// it names the AUTHENTICATED caller. On the public invite routes the field is attacker-controlled
		// and used to override the invite's tenant with any user's tenant (cross-tenant registration).
		const authenticatedUserId = RequestContext.currentUserId();
		if (
			input.createdByUserId &&
			(!authenticatedUserId || String(input.createdByUserId) !== String(authenticatedUserId))
		) {
			delete input.createdByUserId;
		}
		if (input.createdByUserId) {
			const creatingUser = await this.userService.findOneByIdString(input.createdByUserId, {
				relations: {
					tenant: true
				}
			});
			tenant = creatingUser.tenant;
		}
		// Keep the flat FK consistent with the trusted tenant relation (mirrors the roleId pin above).
		if (tenant?.id && input.user) {
			input.user.tenantId = tenant.id;
		}

		// 1.1 Decide whether this registration is allowed to mint an Employee profile at all.
		//
		// `featureAsEmployee` is a PRIVILEGED field: on `/auth/register` it requires an
		// ADMIN/SUPER_ADMIN JWT (RegisterAuthorizationGuard). The invite routes reach this same
		// function through the command bus, so that guard never runs for them — and they do not need
		// the flag either: `InviteAcceptEmployeeHandler` and `InviteAcceptCandidateHandler` create
		// the employee/candidate row themselves, from the invitation. Honouring a body-supplied flag
		// here let an invitee of ANY role self-provision an employee profile with attacker-chosen
		// `allowManualTime` / `allowModifyTime` / `allowDeleteTime` / `billRateValue` /
		// `isTrackingEnabled`.
		const featureAsEmployee = !!input.featureAsEmployee && !input.inviteId;

		// 1.2 A self-registration stays inactive until its e-mail link is clicked (owner decision 4).
		//
		// Self-registration = no invitation and no tenant: an admin creating a user always names the tenant
		// (step 1), and every invite path names both the tenant and the invitation, which itself confirms the
		// address (step 4). Nothing proves that whoever registers an address owns it, so the account cannot
		// sign in (every sign-in path reads active users only) until `UserService.markEmailAsVerified`
		// activates it from the confirmation link. Otherwise an account registered on somebody else's address
		// became a working workspace under that address. This holds for a second account on an address that
		// already has one, too. Only while the deployment verifies addresses at all: with
		// FEATURE_EMAIL_VERIFICATION off nothing could ever activate the account (see
		// signup-email-verification.ts for the operator switch).
		const awaitsEmailConfirmation =
			!input.inviteId &&
			!tenant?.id &&
			signupRequiresEmailVerification() &&
			(await this.emailConfirmationService.isEmailVerificationEnabled());

		// 2. Register new user
		let user: User;

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const userEntity = this.mikroOrmUserRepository.create({
					...input.user,
					tenant,
					...(input.password ? { hash: await this.passwordHashService.hash(input.password) } : {}),
					...(awaitsEmailConfirmation ? { isActive: false } : {})
				});
				await this.mikroOrmUserRepository.persistAndFlush(userEntity);
				user = this.serialize(userEntity);
				onSaved?.(user);

				// 3. Create employee for specific user
				if (featureAsEmployee) {
					const empEntity = this.mikroOrmEmployeeRepository.create(
						this.buildEmployeeRegistrationPayload(input, userEntity, tenant.id, organizationId) as any
					);
					this.assertEmployeeRowIsNew(empEntity);
					await this.mikroOrmEmployeeRepository.persistAndFlush(empEntity);
				}

				// 4. Accepting an invitation verifies the email in its workspace; the owner still confirms it (step 8)
				if (input.inviteId) {
					await this.mikroOrmUserRepository.nativeUpdate(user.id, {
						emailVerifiedAt: freshTimestamp(),
						emailToken: awaitingOwnerToken()
					});
				}

				// 5. Find the latest registered user with role
				const { where, mikroOptions } = parseTypeORMFindToMikroOrm<User>({
					where: { id: user.id },
					relations: { role: true }
				});
				user = this.serialize((await this.mikroOrmUserRepository.findOne(where, mikroOptions)) as User);
				break;
			}
			case MultiORMEnum.TypeORM: {
				const entity = this.typeOrmUserRepository.create({
					...input.user,
					tenant,
					...(input.password ? { hash: await this.passwordHashService.hash(input.password) } : {}),
					...(awaitsEmailConfirmation ? { isActive: false } : {})
				});
				user = await this.typeOrmUserRepository.save(entity);
				onSaved?.(user);

				// 3. Create employee for specific user
				if (featureAsEmployee) {
					const employee = this.typeOrmEmployeeRepository.create(
						this.buildEmployeeRegistrationPayload(input, user, tenant.id, organizationId)
					);
					this.assertEmployeeRowIsNew(employee);
					await this.typeOrmEmployeeRepository.save(employee);
				}

				// 4. Accepting an invitation verifies the email in its workspace; the owner still confirms it (step 8)
				if (input.inviteId) {
					await this.typeOrmUserRepository.update(user.id, {
						emailVerifiedAt: freshTimestamp(),
						emailToken: awaitingOwnerToken()
					});
				}

				// 5. Find the latest registered user with role
				user = await this.typeOrmUserRepository.findOne({
					where: { id: user.id },
					relations: { role: true }
				});
				break;
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}

		// 5b. Record the terms acceptance, now that the user has an id.
		//
		// This is the whole point of the change: the tick becomes a row that
		// says which document, at which version, of which exact text (pinned by
		// sha256 to the published legal corpus), in which language, and by what
		// mechanism. `method` distinguishes the two paths that reach this
		// function — a checkbox during signup and a checkbox on an invite
		// acceptance are legally different events, and "we can't tell which
		// happened" is not a position worth defending.
		//
		// Failures are logged and swallowed deliberately. The claims were
		// already validated against the corpus in step 0, so anything that goes
		// wrong here is an infrastructure fault, and by this point the user row
		// exists: throwing would abandon a created account and send the person
		// back to a form that will now tell them their email is taken. The
		// write is idempotent, so a retry is safe.
		if (isNotEmpty(input.terms)) {
			try {
				const request = RequestContext.currentRequest();

				await this.termsAcceptanceService.record(user.id, input.terms, {
					tenantId: tenant?.id ?? null,
					method: input.inviteId ? 'invite-accept' : 'signup-checkbox',
					// `hashIp` salts and digests this; the address itself is
					// never stored. Without TERMS_IP_SALT nothing is recorded.
					ip: request?.ip ?? null,
					userAgent: request?.headers?.['user-agent'] ?? null
				});
			} catch (error) {
				this.logger.error(
					`Failed to record terms acceptance for user ${user.id}: ${
						error instanceof Error ? error.message : String(error)
					}`,
					error instanceof Error ? error.stack : undefined
				);
			}
		}

		// 6. If organizationId is provided, add the user to the organization
		if (isNotEmpty(input.organizationId)) {
			await this.userOrganizationService.addUserToOrganization(user, input.organizationId);
		}

		// 7. Create Import Records while migrating for a relative user
		if (input.isImporting && input.sourceId) {
			this.commandBus.execute(
				new ImportRecordUpdateOrCreateCommand({
					entityType: this.typeOrmUserRepository.metadata.tableName,
					sourceId: input.sourceId,
					destinationId: user.id
				})
			);
		}

		// Extract integration information. A link on an origin this deployment does not serve is
		// replaced by the configured one (see email-link-origin.ts).
		const integration = withAllowedEmailLinks(
			pick(input, [
				'appName',
				'appLogo',
				'appSignature',
				'appLink',
				'appEmailConfirmationUrl',
				'companyLink',
				'companyName'
			]),
			warnRejectedEmailLink(this.logger, 'the registration emails')
		);

		// 8. If the owner of the email has not confirmed it, send an email verification
		if (!holdsProvenAddress(user)) {
			this.emailConfirmationService.sendEmailVerification(user, integration);
		}

		// Publish the account registration event
		const ctx = RequestContext.currentRequestContext();
		const event = new AccountRegistrationEvent(ctx, user); // ToDo: Send a welcome email to user from events
		await this.eventBus.publish(event);

		// 9. Send a welcome email to the user
		this.emailService.welcomeUser(input.user, languageCode, input.organizationId, input.originalUrl, integration);
		return user;
	}

	/**
	 *
	 * @param id
	 * @param thirdPartyId
	 * @returns
	 */
	async getAuthenticatedUser(id: string, thirdPartyId?: string): Promise<User> {
		return thirdPartyId ? this.userService.getIfExistsThirdParty(thirdPartyId) : this.userService.getIfExists(id);
	}

	/**
	 *
	 * @param token
	 * @returns
	 */
	async isAuthenticated(token: string): Promise<boolean> {
		try {
			const { id, thirdPartyId } = await this.accessTokenService.verify(token);

			if (thirdPartyId) {
				return this.userService.checkIfExistsThirdParty(thirdPartyId);
			}

			return this.userService.checkIfExists(id);
		} catch (error) {
			if (error instanceof JsonWebTokenError || error instanceof UnauthorizedException) {
				return false;
			}
			return false;
		}
	}

	/**
	 * Check if the current user has any of the specified roles
	 *
	 * @param roles Array of role names to check against
	 * @returns A promise that resolves to true if the user has one of the specified roles, false otherwise
	 */
	async hasRole(roles: string[] = []): Promise<boolean> {
		try {
			// A third-party OAuth-app token holds a role only where an approved scope allows it (none does today), so
			// the answer matches what `RequestContext.hasRoles` decides for it (owner decision Q12).
			const oauthAppScopes = RequestContext.currentOAuthAppScopes();
			if (oauthAppScopes !== null) {
				roles = narrowRolesToOAuthAppScopes(roles as RolesEnum[], oauthAppScopes);
			}

			// Get the current role ID from the request context
			const currentRoleId = RequestContext.currentRoleId();

			// Retrieve the role associated with the current user
			const role = await this.roleService.findOneByIdString(currentRoleId);

			// Check if the role has any of the specified roles
			return role ? roles.includes(role.name) : false;
		} catch (err) {
			if (err instanceof JsonWebTokenError) {
				return false;
			}
		}
	}

	/**
	 * Check if the current user has any of the specified permissions
	 *
	 * @param permissions Array of permissions to check against
	 * @returns A promise that resolves to true if the user has one of the specified permissions, false otherwise
	 */
	async hasPermissions(permissions: PermissionsEnum[] = []): Promise<boolean> {
		try {
			// A third-party OAuth-app token holds only the permissions its approved scopes allow (owner decision Q12)
			const oauthAppScopes = RequestContext.currentOAuthAppScopes();
			if (oauthAppScopes !== null) {
				permissions = narrowPermissionsToOAuthAppScopes(permissions, oauthAppScopes);
				if (permissions.length === 0) {
					return false;
				}
			}

			// What a contributor (`AUTHORIZATION_STATE_CONTRIBUTORS`) added or left out is not in the role's rows
			const contribution = RequestContext.currentUser()?.permissionContribution;
			if (contribution) {
				const verdict = contributedVerdict(permissions, contribution);
				if (typeof verdict === 'boolean') {
					return verdict;
				}
				permissions = verdict;
			}

			// Get the current role ID from the request context
			const roleId = RequestContext.currentRoleId();

			//	Check if the role has any of the specified permissions
			const count = await this.roleService.countBy({
				id: roleId,
				isActive: true,
				isArchived: false,
				rolePermissions: {
					permission: In(permissions),
					enabled: true,
					isActive: true,
					isArchived: false
				}
			});
			return count > 0;
		} catch (error) {
			return false;
		}
	}

	/**
	 * Resolves a sign-in through an identity provider (Google, GitHub, Microsoft, Twitter, Keycloak...) to Gauzy.
	 *
	 * Owner decision 5: an account matches only when the provider reports the email verified AND the account has
	 * confirmed that address itself (`UserService.findOAuthLoginUsers`). One match is signed in. Several are never
	 * chosen between: the answer carries a one-time sign-in code instead, and `routeRedirect` takes the person to the
	 * workspace picker the password sign-in shows. No match goes to the register page, as before.
	 *
	 * @param emails The addresses the provider returned, each with whether the provider verified it.
	 * @returns Whether an account matched, with its token, or the workspace picker's sign-in code.
	 */
	async validateOAuthLoginEmail(emails: Array<{ value: string; verified: boolean }>): Promise<{
		success: boolean;
		authData: SocialSignInAuthData;
	}> {
		const response = {
			success: false,
			authData: { jwt: null, userId: null }
		};
		try {
			const requireVerifiedAccount = socialSigninRequiresVerifiedAccount();

			for (const { value, verified } of emails) {
				// Skip unverified emails to prevent account takeover via unverified OAuth addresses
				if (!verified) continue;

				const users = await this.userService.findOAuthLoginUsers(value, { requireVerifiedAccount });
				if (users.length === 0) continue;

				if (users.length === 1) {
					const [user] = users;
					// An account with two-factor authentication on gets no session here: it goes through the workspace
					// picker below, whose sign-in asks for its code.
					const asksForCode = await this.asksForTwoFactorCode(user.id);
					if (!asksForCode) {
						const token = await this.getJwtAccessToken(user);
						return { success: true, authData: { jwt: token, userId: user.id } };
					}
				}

				// Several workspaces, or one that asks for a code: the person picks one, exactly as after a password
				// sign-in.
				const code = await this.issueWorkspaceSigninCode(users);
				return { success: true, authData: { jwt: null, userId: null, workspaces: { email: value, code } } };
			}
			return response;
		} catch (err) {
			// A refused account (a deactivated employee, say) is a 401, not a server error.
			if (err instanceof UnauthorizedException) {
				throw err;
			}
			throw new InternalServerErrorException('validateOAuthLoginEmail', err.message);
		}
	}

	/**
	 * Stores a new one-time workspace sign-in code on exactly these accounts, the code `POST /auth/signin.email/confirm`
	 * (`signinWorkspacesByMagicCode`) exchanges for their workspace picker. It expires like the e-mailed code
	 * (`MAGIC_CODE_EXPIRATION_TIME`), is claimed on first use, and its guesses count against the address there.
	 *
	 * @param users The accounts the picker offers; any other account with the address is left as it is.
	 * @returns The code.
	 */
	private async issueWorkspaceSigninCode(users: IUser[]): Promise<string> {
		const code = generateAlphaNumericCode();
		const codeExpireAt = moment()
			.add(environment.MAGIC_CODE_EXPIRATION_TIME || 600, 'seconds')
			.toDate();
		const ids = users.map((user: IUser) => user.id);

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmUserRepository.nativeUpdate(
					{ id: { $in: ids }, isActive: true, isArchived: false },
					{ code, codeExpireAt }
				);
				break;
			case MultiORMEnum.TypeORM:
				await this.typeOrmUserRepository.update(
					{ id: In(ids), isActive: true, isArchived: false },
					{ code, codeExpireAt }
				);
				break;
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
		return code;
	}

	/**
	 * Generates a JWT access token for a given user.
	 *
	 * This function takes a partial user object, primarily the user's ID,
	 * and retrieves the user's details including their role and permissions.
	 * It then constructs a JWT payload and generates a token.
	 * If the user does not exist, an error is thrown.
	 *
	 * @param request A partial IUser object, mainly containing the user's ID.
	 * @param organizationId Optional organization ID to use for finding the employee.
	 *                       If not provided, uses RequestContext.currentOrganizationId().
	 * @returns A Promise that resolves to a JWT access token string.
	 * @throws Throws an UnauthorizedException if the user is not found or if there is an issue in token generation.
	 */
	public async getJwtAccessToken(
		request: Partial<IUser>,
		organizationId?: ID,
		metadata?: IAccessTokenMetadata,
		expiresAt?: Date
	) {
		const tenantId = request.tenantId || RequestContext.currentTenantId();
		try {
			// Validate that the request contains a user ID
			if (!request.id) {
				throw new Error('User ID is missing in the request.');
			}

			this.logger.debug(`Request getJwtAccessToken with Id: ${request.id}`);

			// Extract the user ID from the request
			const userId = request.id;

			// Retrieve the user's data using Multi-ORM pattern to bypass tenant filtering
			let user: User;

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const { where, mikroOptions } = parseTypeORMFindToMikroOrm<User>({
						where: {
							id: userId,
							tenantId,
							isActive: true,
							isArchived: false
						},
						relations: { role: { rolePermissions: true } },
						order: { createdAt: 'DESC' }
					});
					user = (await this.mikroOrmUserRepository.findOne(where, mikroOptions)) as User;
					break;
				}

				case MultiORMEnum.TypeORM: {
					user = await this.typeOrmUserRepository.findOne({
						where: {
							id: userId,
							tenantId,
							isActive: true,
							isArchived: false
						},
						relations: { role: { rolePermissions: true } },
						order: { createdAt: 'DESC' }
					});
					break;
				}

				default:
					throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
			}

			// Throw an error if the user is not found
			if (!user) {
				this.logger.error(`User not found: ${request.id}`);
				throw new UnauthorizedException();
			}

			// Retrieve the employee details associated with the user.
			// Query directly via repository to bypass TenantAwareCrudService which forces RequestContext.currentTenantId().
			// This ensures correct employee lookup when tenantId differs from RequestContext (e.g. workspace switch).
			let employee: Employee | null = null;
			const employeeAccessWhere: Record<string, any> = {
				userId: user.id,
				tenantId,
				isActive: true,
				isArchived: false,
				...(organizationId && { organizationId })
			};

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const parsed = parseTypeORMFindToMikroOrm<Employee>({ where: employeeAccessWhere });
					employee = (await this.mikroOrmEmployeeRepository.findOne(
						parsed.where,
						parsed.mikroOptions
					)) as Employee;
					break;
				}
				case MultiORMEnum.TypeORM: {
					employee = await this.typeOrmEmployeeRepository.findOne({ where: employeeAccessWhere });
					break;
				}
				default:
					throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
			}

			// The account of a member without an account (a placeholder) gets no access token either, whichever
			// path asks for one. Its user has no email and no password, so no sign-in finds it; this is the guard
			// behind that. The active record found above says it at no cost: no other member is ever filed for that
			// user (EmployeeService.assertNotPlaceholderAccount).
			if (employee?.isPlaceholder) {
				this.logger.warn(`Access token refused: user ${user.id} stands behind a member without an account`);
				throw new UnauthorizedException();
			}

			// An embed token acts for the one member the exchange resolved, active in the credential's organization.
			// Should that member have been ended since, it is refused rather than minted for no member at all.
			if (metadata?.embedEmployeeId && employee?.id !== metadata.embedEmployeeId) {
				this.logger.warn(`Access token refused: embed member ${metadata.embedEmployeeId} is not active here`);
				throw new UnauthorizedException();
			}

			// A deactivated employee (every employee record inactive or archived) gets no access token,
			// whichever path asks for one: password login, workspace sign-in, token refresh, workspace or
			// organization switch, provider sign-in, OAuth app code exchange. This is the one place they all
			// mint through. The active record found above already proves the user is not one, so only a
			// user without one (an admin, a viewer, or an employee active elsewhere) pays for the lookup.
			if (!employee) {
				const records = await this.findEmployeeRecordsOfUser(user.id);
				if (isPlaceholderAccount(records)) {
					this.logger.warn(`Access token refused: user ${user.id} stands behind a member without an account`);
					throw new UnauthorizedException();
				}
				if (isDeactivatedEmployee(records)) {
					this.logger.warn(`Access token refused: user ${user.id} is a deactivated employee`);
					throw new UnauthorizedException();
				}
			}

			const sessionClaims = await this.firstPartySessionClaims(userId, metadata);

			// Create a payload for the JWT token
			const payload: JwtPayload = {
				id: user.id,
				tenantId: user.tenantId ?? null,
				organizationId: organizationId ?? employee?.organizationId ?? null,
				employeeId: employee ? employee.id : null,
				role: user.role ? user.role.name : null,
				// The permission list stays out of the token unless an integration asks for it back (see
				// access-token-claims.ts): requests are authorized against the role's CURRENT permissions, loaded
				// by JwtStrategy, and the list made a super admin's token 11.5 KB — past nginx's 8 KB header line.
				...(accessTokenCarriesPermissions()
					? {
							permissions:
								user.role?.rolePermissions?.filter((rp) => rp.enabled).map((rp) => rp.permission) ?? null
						}
					: {}),
				ipAddress: RequestContext.currentIp(),
				userAgent: RequestContext.currentUserAgent(),
				// Which app the request came from, for the sessions list (ever-co/ever-gauzy#11983)
				...sessionSourceOf(RequestContext.currentRequest()?.headers),
				...sessionClaims,
				...(metadata?.clientId && { clientId: metadata.clientId }),
				// Only the OAuth-app code exchange passes it: the client and scopes the user approved (oauth-app-scope.ts).
				...(metadata?.oauthApp && { oauthApp: metadata.oauthApp }),
				// Only the API token exchange passes it: the API token behind this session (user-api-token-session.ts).
				...(metadata?.apiTokenId && { apiTokenId: metadata.apiTokenId }),
				// Only the embed exchange passes them: the credential and the member (embed/embed-session.ts).
				...(metadata?.embedCredentialId && {
					embedCredentialId: metadata.embedCredentialId,
					embedEmployeeId: metadata.embedEmployeeId,
					...(metadata.embedOrigin && { embedOrigin: metadata.embedOrigin }),
					...(metadata.embedClientId && { embedClientId: metadata.embedClientId }),
					...(metadata.embedGrantId && { embedGrantId: metadata.embedGrantId })
				})
			};

			// Generate the JWT access token using the payload
			return this.accessTokenService.generate(userId, payload, expiresAt);
		} catch (error) {
			// Log and rethrow any errors encountered during the process
			this.logger.error('Error while generating JWT access token:', error?.message);
			throwIfDatabaseUnavailable(error);
			throw new UnauthorizedException();
		}
	}

	/**
	 * Generates a JWT refresh token for a given user.
	 *
	 * This function takes a user object and constructs a JWT payload with the user's
	 * ID, email, tenant ID, and role. It then generates a refresh token based on this payload.
	 *
	 * @param user A partial IUser object containing at least the user's ID, email, and role.
	 * @param organizationId Optional organization ID to include in the token.
	 * @param metadata Optional metadata to include in the token payload.
	 * @returns A Promise that resolves to a JWT refresh token string.
	 * @throws Logs an error and throws an exception if the token generation fails.
	 */
	public async getJwtRefreshToken(
		user: Partial<IUser>,
		organizationId?: ID,
		metadata?: IRefreshTokenMetadata
	): Promise<string> {
		try {
			// Ensure the user object contains the necessary information
			if (!user.id || !user.email) {
				throw new Error('User ID or email is missing.');
			}

			const sessionClaims = await this.liveSessionClaims(user.id);

			// Construct the JWT payload with organization context
			const payload = {
				id: user.id,
				email: user.email,
				tenantId: user.tenantId || null,
				organizationId: organizationId || user.lastOrganizationId || null,
				role: user.role ? user.role.name : null,
				ipAddress: RequestContext.currentIp(),
				userAgent: RequestContext.currentUserAgent(),
				...sessionSourceOf(RequestContext.currentRequest()?.headers),
				...sessionClaims,
				...(metadata?.clientId && { clientId: metadata.clientId })
			};

			return this.refreshTokenService.generate(user.id, payload);
		} catch (error) {
			this.logger.error('Error while generating JWT refresh token:', error?.message);
			throwIfDatabaseUnavailable(error);
			throw new UnauthorizedException('Unable to generate refresh token');
		}
	}

	/**
	 * Rotates the JWT refresh token for a given user.
	 *
	 * This function takes an existing refresh token, validates it, and generates a new refresh token with updated payload information.
	 * It ensures that the user information is up-to-date and includes organization context if provided.
	 *
	 * @param token The existing JWT refresh token to be rotated.
	 * @param user A partial IUser object containing at least the user's ID, email, and role.
	 * @param organizationId Optional organization ID to include in the new token.
	 * @param metadata Optional metadata to include in the token payload.
	 * @returns A Promise that resolves to a new JWT refresh token string.
	 * @throws Logs an error and throws an exception if the token rotation fails.
	 */
	public async rotateRefreshToken(
		token: string,
		user: Partial<IUser>,
		organizationId?: ID,
		metadata?: IRefreshTokenMetadata
	): Promise<string> {
		try {
			// Ensure the user object contains the necessary information
			if (!user.id || !user.email) {
				throw new Error('User ID or email is missing.');
			}

			const sessionClaims = await this.liveSessionClaims(user.id);

			// Construct the JWT payload with organization context
			const payload = {
				id: user.id,
				email: user.email,
				tenantId: user.tenantId || null,
				organizationId: organizationId || user.lastOrganizationId || null,
				role: user.role ? user.role.name : null,
				ipAddress: RequestContext.currentIp(),
				userAgent: RequestContext.currentUserAgent(),
				...sessionSourceOf(RequestContext.currentRequest()?.headers),
				...sessionClaims,
				...(metadata?.clientId && { clientId: metadata.clientId })
			};

			return this.refreshTokenService.rotate(token, payload);
		} catch (error) {
			this.logger.error('Error while rotating JWT refresh token:', error?.message);
			throwIfDatabaseUnavailable(error);
			throw new UnauthorizedException('Unable to rotate refresh token');
		}
	}

	/**
	 * Get JWT access token from JWT refresh token
	 *
	 * Extracts the organization context from the refresh token to maintain
	 * the user's organization selection across token refreshes.
	 *
	 * Note: The refresh token is organization-specific (contains organizationId).
	 * When refreshing, the new access token will use the same organization context.
	 * To switch organizations, use the /auth/switch-organization endpoint instead.
	 *
	 * @returns {Promise<{ token: string, refresh_token: string } | null>}
	 */
	async getAccessTokenFromRefreshToken(): Promise<{ token: string; refresh_token: string } | null> {
		try {
			// Get the current user from the request context
			const user = RequestContext.currentUser();

			// If no user is found, return null
			if (!user) return null;

			// The organization the refresh token was minted for while the user is still a member of it, so the client
			// keeps the organization it works in; otherwise the stored one (see `resolveRefreshOrganizationId`).
			const organizationId = await this.resolveRefreshOrganizationId(user);

			// Get and return the JWT access token for the user with organization context
			const [access_token, refresh_token] = await Promise.all([
				this.getJwtAccessToken(user, organizationId),
				this.getJwtRefreshToken(user, organizationId)
			]);

			// Update the user's current refresh token in the database
			await this.userService.setCurrentRefreshToken(refresh_token, user.id);

			// Return both the new access token and refresh token
			return { token: access_token, refresh_token };
		} catch (error) {
			// If the error is an UnauthorizedException or subclass, re-throw it so controllers return 401, and an
			// unreachable database as the 503 a client retries with the same token
			if (
				error instanceof UnauthorizedException ||
				error instanceof ServiceUnavailableException ||
				(error && typeof error.status === 'number' && error.status === 401)
			) {
				throw error;
			}
			// Otherwise, log and return null for non-auth/internal errors
			this.logger.error('Error while retrieving JWT access token from refresh token:', error?.message);
			return null;
		}
	}

	/**
	 * Rotates the JWT tokens for the current user. The new tokens keep the organization of the refresh token (see
	 * `resolveRefreshOrganizationId`).
	 *
	 * @param token - The current refresh token.
	 * @param metadata - Optional metadata to include in the token payload.
	 * @returns {Promise<ITokenPair | null>} - The new access and refresh tokens, or null if an error occurs.
	 */
	async rotateTokens(token: string, metadata?: IRefreshTokenMetadata): Promise<ITokenPair | null> {
		try {
			// Get the current user from the request context
			const user = RequestContext.currentUser();

			// If no user is found, return null
			if (!user) return null;

			// The organization the refresh token was minted for while the user is still a member of it, so the client
			// keeps the organization it works in; otherwise the stored one (see `resolveRefreshOrganizationId`).
			const organizationId = await this.resolveRefreshOrganizationId(user);

			// The new tokens stay in the session of the refresh token they replace (already verified by the guard). A
			// refresh token minted before sessions were named starts one here: a session no sign-out can have named yet.
			const refreshPayload = decode(token);
			const isNamedSession = readSessionClaims(refreshPayload) !== null;
			keepSessionForRequest(user.id, sessionOfRefreshToken(refreshPayload), isNamedSession);

			// Get and return the JWT access token for the user with organization context
			// Generate the access token first (non-destructive). Only rotate the refresh token after
			// successful access-token generation to avoid revoking the old refresh token if
			// access-token generation fails.
			const access_token = await this.getJwtAccessToken(user, organizationId, metadata);
			const refresh_token = await this.rotateRefreshToken(token, user, organizationId, metadata);

			// Update the user's current refresh token in the database
			await this.userService.setCurrentRefreshToken(refresh_token, user.id);

			// Return both the new access token and refresh token
			return { token: access_token, refresh_token };
		} catch (error) {
			// If the error is an UnauthorizedException or subclass, re-throw it so controllers return 401, and an
			// unreachable database as the 503 a client retries with the same token
			if (
				error instanceof UnauthorizedException ||
				error instanceof ServiceUnavailableException ||
				(error && typeof error.status === 'number' && error.status === 401)
			) {
				throw error;
			}
			// Otherwise, log and return null for non-auth/internal errors
			this.logger.error('Error while retrieving JWT access token from refresh token:', error?.message);
			return null;
		}
	}

	/**
	 * The session claims of an access token: a sign-in's session for a first-party token, none for a token an API
	 * token or a third-party application exchanged for, which are not sessions of the user (they have their own pages).
	 *
	 * @param userId The user the token is for.
	 * @param metadata The metadata the token is minted with.
	 * @returns The claims to write into the token.
	 */
	private async firstPartySessionClaims(
		userId: ID,
		metadata?: IAccessTokenMetadata
	): Promise<Partial<IUserSessionClaims>> {
		const isDelegated = !!metadata?.apiTokenId || !!metadata?.oauthApp || !!metadata?.embedCredentialId;
		if (isDelegated) {
			return {};
		}
		return this.liveSessionClaims(userId);
	}

	/**
	 * The session claims of a token minted now for `userId` (see `sessionForMint`), refused for a session its user signed
	 * out (ever-co/ever-gauzy#11921). A request authenticated just before the sign-out (an organization or workspace
	 * switch, a refresh) still reaches this mint; reading the sign-out marker here keeps it from minting a token in the
	 * signed-out session after the sign-out's last read of the session's tokens. A session this request starts is new,
	 * and is not read.
	 *
	 * @param userId The user the token is for.
	 * @returns The claims to write into the token.
	 * @throws UnauthorizedException when the session was signed out.
	 */
	private async liveSessionClaims(userId: ID): Promise<IUserSessionClaims> {
		const { claims, inherited } = sessionForMint(userId);
		if (!inherited) {
			return claims;
		}
		const isSignedOut = await this.accessTokenService.isSessionSignedOut(userId, claims.sessionId);
		if (isSignedOut) {
			this.logger.warn(`Token refused: session ${claims.sessionId} of user ${userId} was signed out`);
			throw new UnauthorizedException();
		}
		return claims;
	}

	/**
	 * Sends a unique authentication code to the user's email for workspace sign-in.
	 *
	 * @param input - User email input along with partial app integration configuration.
	 * @param locale - Language/locale for email content.
	 * @returns {Promise<void>} - A promise indicating the completion of the operation.
	 */
	async sendWorkspaceSigninCode(
		input: ISigninCodeRequestInput & Partial<IAppIntegrationConfig>,
		locale: LanguagesEnum
	): Promise<void> {
		const { email } = input;

		// Check if the email is provided
		if (!email) {
			this.logger.warn('Magic login code request rejected: email is required');
			return;
		}

		try {
			const users = await this.findUsersForSigninCode(email);

			// If no user found with the email, return
			if (users.length === 0) {
				// Silently succeed to prevent user enumeration
				this.logger.debug('Magic login code request: no matching users found');
				return;
			}

			// Generate a random alphanumeric code
			let magicCode: string;

			let isDemoCode = false;

			// Check if the environment variable 'DEMO' is set to 'true' and the Node.js environment is set to 'development'
			const IS_DEMO = process.env.DEMO === 'true' && process.env.NODE_ENV === 'development';

			this.logger.debug(`Auth Is Demo: ${IS_DEMO}`);

			// If it's a demo environment, handle special cases
			if (IS_DEMO) {
				const demoEmployeeEmail = environment.demoCredentialConfig?.employeeEmail || 'employee@ever.co';
				const demoAdminEmail = environment.demoCredentialConfig?.adminEmail || 'local.admin@ever.co';

				this.logger.debug(`Demo Employee Email: ${demoEmployeeEmail}`);
				this.logger.debug(`Demo Admin Email: ${demoAdminEmail}`);

				// Check the value of the 'email' variable against certain demo email addresses
				if (email === demoEmployeeEmail || email === demoAdminEmail) {
					magicCode = DEMO_PASSWORD_LESS_MAGIC_CODE || environment.demoCredentialConfig?.employeePassword;
					isDemoCode = true;
				}
			}

			if (!isDemoCode) {
				magicCode = generateAlphaNumericCode();
			}

			// Calculate the expiration time for the code
			const codeExpireAt = moment()
				.add(environment.MAGIC_CODE_EXPIRATION_TIME || 600, 'seconds')
				.toDate();

			// Update each user record individually (not blanket-update all users sharing the email)
			// This prevents cross-tenant magic code leaking
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					for (const user of users) {
						await this.mikroOrmUserRepository.nativeUpdate(user.id, { code: magicCode, codeExpireAt });
					}
					break;
				}
				case MultiORMEnum.TypeORM: {
					for (const user of users) {
						await this.typeOrmUserRepository.update(user.id, { code: magicCode, codeExpireAt });
					}
					break;
				}
				default:
					throw new Error(`ORM type not implemented: ${this.ormType}`);
			}

			// Still do NOT log the magic code: only EmailService prints it, in local development or with PRINT_EMAIL_CODES
			this.logger.debug(`Magic code sent for email: ${email}, expires at: ${codeExpireAt}`);

			// If it's not a demo code, send the magic code to the user's email
			if (!isDemoCode) {
				// Extract integration information
				let appIntegration = pick(input, [
					'appName',
					'appLogo',
					'appSignature',
					'appLink',
					'companyLink',
					'companyName',
					'appMagicSignUrl'
				]);

				// Override the default config by merging in the provided values - except a link on an
				// origin this deployment does not serve: the email carries the sign-in code, so its link
				// may only lead to one of the deployment's own front ends. Such a link is replaced by the
				// configured one; the response to the caller does not change (see email-link-origin.ts).
				const integration = deepMerge(
					environment.appIntegrationConfig,
					withAllowedEmailLinks(appIntegration, warnRejectedEmailLink(this.logger, 'the sign-in code email'))
				);

				// To the address as the account has it stored, never as it was typed
				const { email: mailbox } = users.find((user) => user.email === email) ?? users[0];

				let magicLink: string;
				const hasLink = !input.codeOnly && !!integration.appMagicSignUrl;

				if (hasLink) {
					magicLink = `${integration.appMagicSignUrl}?email=${encodeURIComponent(
						mailbox
					)}&code=${encodeURIComponent(magicCode)}`;
				}

				// Still do NOT log the magic link: only EmailService prints it, in local development or with PRINT_EMAIL_CODES
				this.logger.debug(`Magic link generated for email: ${email}`);

				// Sent without waiting, as the password reset is: an address with an account must not answer later than
				// one without.
				this.emailService
					.sendMagicLoginCode({
						email: mailbox,
						magicCode,
						magicLink,
						locale,
						integration
					})
					.catch((error) => {
						this.logger.error(`Error while sending workspace magic login code: ${error?.message}`);
					});
			}
		} catch (error) {
			this.logger.error(`Error while sending workspace magic login code: ${error?.message}`);
		}
	}

	/**
	 * The accounts a sign-in code is written to: those of this very address, since the code is mailed to it.
	 *
	 * @param email - The address the code was asked for.
	 */
	private async findUsersForSigninCode(email: string): Promise<Array<Pick<User, 'id' | 'email'>>> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const users = await this.mikroOrmUserRepository.find({ email }, { fields: ['id', 'email'] });
				return accountsOfAddress(users, email);
			}
			case MultiORMEnum.TypeORM: {
				const users = await this.typeOrmUserRepository.find({
					where: { email },
					select: { id: true, email: true }
				});
				return accountsOfAddress(users, email);
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
	}

	/**
	 * Validate a magic code and return the available workspaces for the user.
	 *
	 * The magic code is invalidated immediately after validation so it cannot
	 * be replayed. A short-lived signed JWT is returned per workspace — that
	 * JWT is the proof of authentication for the subsequent
	 * `workspaceSigninVerifyToken` call.
	 *
	 * @param payload - The user email and magic code input.
	 * @param includeTeams - Whether to include team information in the workspace response.
	 * @returns The user sign-in workspace response.
	 */
	async signinWorkspacesByMagicCode(
		payload: IUserEmailInput & IUserCodeInput,
		includeTeams: boolean
	): Promise<IUserSigninWorkspaceResponse> {
		// The magic code is six alphanumeric characters, so the per-account counter is the control
		// that actually bounds guessing here. Checked outside the catch, which turns everything
		// into a 401.
		const attempt = await this.loginAttemptService.begin(LoginAttemptScope.MAGIC_CODE, payload?.email);

		try {
			const { email, code } = payload;

			// Check for missing email or code
			if (!email || !code) {
				throw new UnauthorizedException();
			}

			// Find users matching the criteria
			let users: User[];

			// Build the shared lookup criteria once, reused by both ORM adapters
			const where = {
				email,
				code,
				codeExpireAt: MoreThanOrEqual(new Date()),
				isActive: true,
				isArchived: false
			};

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const { where: mikroWhere, mikroOptions } = parseTypeORMFindToMikroOrm<User>({
						where,
						relations: { tenant: true }
					});
					users = (await this.mikroOrmUserRepository.find(mikroWhere, mikroOptions)) as User[];
					break;
				}
				case MultiORMEnum.TypeORM: {
					users = await this.typeOrmUserRepository.find({ where, relations: { tenant: true } });
					break;
				}
				default:
					throw new Error(`ORM type not implemented: ${this.ormType}`);
			}
			users = accountsOfAddress(users, email);

			// Build the workspace response based on the matching users
			const response: IUserSigninWorkspaceResponse = await this.createUserSigninWorkspaceResponse({
				users,
				code,
				email,
				includeTeams,
				holdsAddress: true
			});

			// Return the response if there are matching workspaces
			if (response.total_workspaces > 0) {
				// Claim the code before releasing the workspace tokens. The lookup above only READ
				// it, so two requests carrying the same code are still running side by side here;
				// the conditional update is what picks a winner, because its WHERE clause still
				// contains the code and the loser therefore matches zero rows. Invalidating without
				// checking the count — as this used to — meant both requests were handed valid
				// signed workspace tokens from a single single-use code.
				const claimed = await this.userService.invalidateMagicCode(email, code);

				if (claimed === 0) {
					throw new UnauthorizedException();
				}

				await attempt.succeed();

				return response;
			}

			throw new UnauthorizedException();
		} catch (error) {
			// A wrong, expired or already-claimed code is raised above as UnauthorizedException; only
			// that counts against the account. A lookup or claim that failed for infrastructure reasons
			// says nothing about the code.
			if (error instanceof UnauthorizedException) {
				await attempt.fail();
			} else {
				await attempt.release();
			}
			throw new UnauthorizedException();
		}
	}

	/**
	 * Verify a workspace signin JWT and issue access/refresh tokens.
	 *
	 * The magic code was already validated and invalidated by
	 * `signinWorkspacesByMagicCode`. The signed JWT (verified via
	 * `JWT_SECRET` with a short expiry) is the sole proof of
	 * authentication here — no DB code check is needed.
	 *
	 * @param input - The user email and token input.
	 * @returns An object containing user information and tokens.
	 */
	async workspaceSigninVerifyToken(
		input: IUserEmailInput & IUserTokenInput & ILastOrganization & ILastTeam
	): Promise<IAuthResponse | null> {
		try {
			const { email, token, lastOrganizationId, lastTeamId } = input;

			// Check for missing email or token
			if (!email || !token) {
				throw new UnauthorizedException();
			}

			// Verify and decode the JWT token. Only a workspace sign-in token is accepted, and it must
			// name its user and email (see `verifyToken`).
			const payload = this.verifyToken(token);

			const { userId, tenantId } = payload;
			const holdsAddress = payload.holdsAddress === true;

			// A tenant-less user (not onboarded yet) legitimately carries `tenantId: null`, which the
			// lookup below turns into `IS NULL`. Anything else must be a real id: an absent value
			// would be dropped from the `where` and widen the lookup (GHSA-28wv-vrxj-rp4q).
			if (tenantId !== null && !isNonEmptyString(tenantId)) {
				throw new UnauthorizedException();
			}

			// The token was issued for ONE email; it cannot be replayed for another account.
			if (payload.email.trim().toLowerCase() !== String(email).trim().toLowerCase()) {
				throw new UnauthorizedException();
			}

			// The magic code was already consumed by signinWorkspacesByMagicCode.
			// The signed JWT is the proof of auth — verify identity and account status only.
			const { user, employee } = await this.findSigninAccount(userId, payload.email, tenantId);

			if (!isIssuedForCurrentPassword(payload.passwordFingerprint, user)) {
				throw new UnauthorizedException();
			}

			// Two-factor authentication on: the first factor is proven (this token), and the session waits for a code
			// (`POST /auth/two-factor/verify`), which issues it here with the same organization and team.
			if (await this.asksForTwoFactorCode(user.id)) {
				throw twoFactorRequiredFor({
					userId: user.id,
					email: user.email,
					tenantId: user.tenantId ?? null,
					lastOrganizationId,
					lastTeamId,
					holdsAddress
				});
			}

			if (holdsAddress) {
				proveAddressForSession(user);
			}
			return await this.issueWorkspaceSession(user, employee, { lastOrganizationId, lastTeamId });
		} catch (error) {
			if (error instanceof TwoFactorRequiredException) {
				throw error;
			}
			if (error?.name === 'TokenExpiredError') {
				throw new BadRequestException('JWT token has been expired.');
			}
			this.logger.error(`Error while signin workspace for specific tenant: ${error?.message}`);
			throw new UnauthorizedException(error?.message);
		}
	}

	/**
	 * Completes a sign-in that waited for a two-factor code (ever-co/ever-gauzy#11916): the challenge the sign-in
	 * answered proves its first factor, the code (or a recovery code) the second, and the session is issued as the
	 * workspace sign-in issues it, with the organization and team the sign-in asked for.
	 *
	 * @param input The challenge and the code.
	 * @returns The session.
	 * @throws UnauthorizedException for a challenge that is not valid or too old, a wrong code, or an account that can
	 * no longer sign in; HttpException 429 after too many wrong codes.
	 */
	async signinWithTwoFactorCode(input: ITwoFactorVerifyInput): Promise<IAuthResponse> {
		const claims: TwoFactorChallengeClaims = verifyTwoFactorChallenge(input?.challenge);

		await this.userTwoFactorService.verifySecondFactor(claims.userId, input);

		try {
			const { user, employee } = await this.findSigninAccount(claims.userId, claims.email, claims.tenantId);
			if (claims.holdsAddress) {
				proveAddressForSession(user);
			}
			return await this.issueWorkspaceSession(user, employee, {
				lastOrganizationId: claims.lastOrganizationId,
				lastTeamId: claims.lastTeamId
			});
		} catch (error) {
			this.logger.error(`Error while completing a two-factor sign-in: ${error?.message}`);
			throw new UnauthorizedException();
		}
	}

	/**
	 * The account a proven sign-in names, if it may still sign in: active, not archived, and not a deactivated employee.
	 *
	 * @param userId The user.
	 * @param email The address the proof was issued for.
	 * @param tenantId The tenant, null for a user not onboarded yet.
	 * @throws UnauthorizedException for an employee that is no longer active; the lookup throws for no account.
	 */
	private async findSigninAccount(
		userId: ID,
		email: string,
		tenantId: ID | null
	): Promise<{ user: User; employee: IEmployee | null }> {
		const where = {
			id: userId,
			email,
			tenantId,
			isActive: true,
			isArchived: false
		};

		// Look up the user with role relation
		let user: User;

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const parsed = parseTypeORMFindToMikroOrm<User>({ where, relations: { role: true } });
				user = (await this.mikroOrmUserRepository.findOneOrFail(parsed.where, parsed.mikroOptions)) as User;
				break;
			}
			case MultiORMEnum.TypeORM: {
				user = await this.typeOrmUserRepository.findOneOrFail({ where, relations: { role: true } });
				break;
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}

		// Retrieve the employee details associated with the user
		const employee = await this.employeeService.findOneByUserId(user.id);

		// Check if the employee is active and not archived
		if (employee && (!employee.isActive || employee.isArchived)) {
			throw new UnauthorizedException();
		}

		return { user, employee };
	}

	/**
	 * Issues the session of a proven workspace sign-in: its organization, its tokens, and the organization and team it
	 * persists as the user's last ones.
	 *
	 * @param user The account.
	 * @param employee Its employee, when it is one.
	 * @param scope The organization and team the sign-in asked for.
	 */
	private async issueWorkspaceSession(
		user: User,
		employee: IEmployee | null,
		{ lastOrganizationId, lastTeamId }: ILastOrganization & ILastTeam
	): Promise<IAuthResponse> {
		// Determine organization context for tokens. The REQUESTED organization is a
		// client-supplied hint, not an entitlement: unlike the server-persisted fallbacks
		// it must be backed by an active membership (the same criteria `switchOrganization`
		// enforces) before it may scope the token — otherwise any workspace-token holder
		// could mint a token claiming a sibling organization of the tenant. An unbacked
		// hint (e.g. a stale client cache after the membership was revoked) falls back to
		// the persisted values instead of failing the whole signin. The persisted organization is held to
		// the same membership rule: a stale one is replaced (see `resolveStoredOrganizationId`).
		const storedOrganizationId = user.lastOrganizationId || null;
		const requested =
			!!lastOrganizationId &&
			(await this.hasActiveOrganizationMembership(user.id, lastOrganizationId, user.tenantId));
		let organizationId: ID | null;
		if (requested) {
			organizationId = lastOrganizationId;
		} else {
			organizationId = (await this.resolveStoredOrganizationId(user)) ?? employee?.organizationId;
		}

		// Same backfill as `login()`: a non-employee user with no persisted preference gets
		// their first active organization membership so the token carries a usable scope.
		if (!organizationId) {
			organizationId = await this.resolveDefaultOrganizationId(user.id, user.tenantId);
		}

		// The organization `setLastOrganizationAndTeam` below persists: the requested one, or the one resolved for
		// a user with nothing stored. A stored organization is not written again: a valid one is already there,
		// and a stale one was already replaced by `resolveStoredOrganizationId` with a write conditional on the
		// stale value, which a second, unconditional write here would undo when another request switched the
		// user's organization in the meantime.
		const organizationToStore = requested || !storedOrganizationId ? organizationId : undefined;
		const teamToStore = await this.teamOfTenant(lastTeamId, user.tenantId);

		// Generate access and refresh tokens concurrently
		const [accessToken, refreshToken] = await Promise.all([
			this.getJwtAccessToken(user, organizationId),
			this.getJwtRefreshToken(user, organizationId)
		]);

		await Promise.all([
			// Store refresh token and update login metadata concurrently
			this.userService.setCurrentRefreshToken(refreshToken, user.id),
			this.userService.setUserLastLoginTimestamp(user.id),

			// Persist the resolved organization/team preference so the DB stays
			// in sync with whatever value was embedded in the tokens above.
			this.userService.setLastOrganizationAndTeam(user.id, organizationToStore, teamToStore)
		]);

		const twoFactorSetupRequired = await this.isTwoFactorSetupRequired(user, organizationId);

		return {
			user: new User({
				...user,
				...(employee && { employee })
			}),
			token: accessToken,
			refresh_token: refreshToken,
			...(twoFactorSetupRequired && { twoFactorSetupRequired })
		};
	}

	/**
	 * The team a sign-in asks to open next, when the user's tenant may link it. A team of another tenant is left out and
	 * the sign-in goes on, as it does for an organization the user is not a member of.
	 *
	 * @param teamId The team the sign-in names.
	 * @param tenantId The user's tenant.
	 */
	private async teamOfTenant(teamId: ID | undefined, tenantId: ID | null): Promise<ID | undefined> {
		if (!teamId || !tenantId) {
			return undefined;
		}
		const { manager, metadata } = this.typeOrmUserRepository;
		try {
			await assertGraphNotForeign(manager, metadata, [{ lastTeamId: teamId }], tenantId);
			return teamId;
		} catch {
			return undefined;
		}
	}

	/**
	 * Whether a new session must tell its member to set up two-factor authentication: their organization requires it
	 * and they have not turned it on. A hint for the client only, so a failed read answers false and never fails the
	 * sign-in.
	 *
	 * @param user The member.
	 * @param organizationId The organization of the session.
	 */
	private async isTwoFactorSetupRequired(user: IUser, organizationId: ID | null | undefined): Promise<boolean> {
		if (!this.userTwoFactorService) {
			return false;
		}
		try {
			return await this.userTwoFactorService.isSetupRequired(user.id, organizationId, user.tenantId);
		} catch (error) {
			this.logger.warn(
				`Could not read whether user ${user.id} must set up two-factor authentication: ${error?.message}`
			);
			return false;
		}
	}

	/**
	 * Whether the sign-ins of a user ask for a two-factor code. Public for the other paths that end with a session (an
	 * invitation accepted by an existing account).
	 *
	 * Nest always injects the two-factor store (the constructor parameter is required, so the application does not
	 * start without it). An instance built by hand without it, as the unit specs of the other sign-in rules build
	 * this service, has no store: nobody it signs in has two-factor authentication on.
	 *
	 * @param userId The user.
	 */
	public async asksForTwoFactorCode(userId: ID): Promise<boolean> {
		if (!this.userTwoFactorService) {
			return false;
		}
		return await this.userTwoFactorService.isEnabled(userId);
	}

	/**
	 * Which of these users have two-factor authentication on, in one read (see {@link asksForTwoFactorCode}).
	 *
	 * @param userIds The users.
	 */
	private async usersAskingForTwoFactorCode(userIds: ID[]): Promise<Set<ID>> {
		if (!this.userTwoFactorService) {
			return new Set();
		}
		return await this.userTwoFactorService.enabledAmong(userIds);
	}

	/**
	 * Verify a workspace sign-in token and return its payload.
	 *
	 * Every purpose-specific token is signed with the same JWT_SECRET. Accepting any of them here
	 * let an appointment, invite, estimate or password-reset token (no `userId`, so the lookup
	 * fell back to the attacker-chosen body email) sign in as another user (GHSA-28wv-vrxj-rp4q).
	 * Workspace tokens are short-lived, so untyped (legacy) tokens are NOT accepted.
	 *
	 * @param token - The JWT token to verify.
	 * @returns The token payload or throws an error.
	 */
	private verifyToken(token: string): JwtPayload & IWorkspaceSigninClaims {
		try {
			return verifyPurposeToken<IWorkspaceSigninClaims>(
				token,
				TokenPurposeEnum.WORKSPACE_SIGNIN,
				{ requiredClaims: ['userId', 'email'] }
			);
		} catch (error) {
			if (error instanceof PurposeTokenError && error.reason === 'expired') {
				throw new BadRequestException('JWT token has expired.');
			}
			this.logger.error(`Error while verifying workspace sign-in token: ${error?.message}`);
			throw new UnauthorizedException();
		}
	}

	/**
	 * Get teams for a user within a specific tenant.
	 *
	 * @param tenantId The ID of the tenant.
	 * @param userId The ID of the user.
	 * @param employeeId The ID of the employee (optional).
	 *
	 * @returns A Promise that resolves to an array of IOrganizationTeam objects.
	 */
	private async getTeamsForUser(tenantId: ID, userId: ID, employeeId: ID | null): Promise<IOrganizationTeam[]> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const knex = (this.mikroOrmOrganizationTeamRepository as any).getKnex();
				const alias = 'organization_team';

				let sq = knex(alias)
					.select([
						knex.raw(p(`"${alias}"."id" AS "team_id"`)),
						knex.raw(p(`"${alias}"."name" AS "team_name"`)),
						knex.raw(p(`"${alias}"."logo" AS "team_logo"`)),
						knex.raw(p(`COALESCE(COUNT("team_member"."id"), 0) AS "team_member_count"`)),
						knex.raw(p(`"${alias}"."profile_link" AS "profile_link"`)),
						knex.raw(p(`"${alias}"."prefix" AS "prefix"`))
					])
					.innerJoin(
						'organization_team_employee AS team_member',
						`team_member.organizationTeamId`,
						`${alias}.id`
					)
					.where(`${alias}.tenantId`, tenantId)
					.andWhere(`${alias}.isActive`, true)
					.andWhere(`${alias}.isArchived`, false)
					// Raw knex skips MikroORM's soft-delete filter: a deleted team (one of a soft-deleted
					// organization included) is left out here as the TypeORM query builder leaves it out.
					.whereNull(`${alias}.deletedAt`);

				// Sub Query: only assigned teams for specific organizations
				const orgSubQuery = knex('user_organization')
					.select('user_organization.organizationId')
					.where('user_organization.isActive', true)
					.andWhere('user_organization.isArchived', false)
					.andWhere('user_organization.userId', userId)
					.andWhere('user_organization.tenantId', tenantId)
					.distinct();

				sq = sq.whereIn(`${alias}.organizationId`, orgSubQuery);

				// Only teams of an organization that is not soft deleted, whatever the state of the team's own row
				sq = sq.whereIn(
					`${alias}.organizationId`,
					knex('organization').select('organization.id').whereNull('organization.deletedAt')
				);

				// Sub Query: only assigned teams for a specific employee
				const teamSubQuery = knex('organization_team_employee')
					.select('organization_team_employee.organizationTeamId')
					.where('organization_team_employee.isActive', true)
					.andWhere('organization_team_employee.isArchived', false)
					.andWhere('organization_team_employee.tenantId', tenantId)
					.whereIn('organization_team_employee.organizationId', orgSubQuery);

				if (isNotEmpty(employeeId)) {
					teamSubQuery.andWhere('organization_team_employee.employeeId', employeeId);
				}

				sq = sq.whereIn(`${alias}.id`, teamSubQuery);

				sq = sq.groupBy(`${alias}.id`).orderBy(`${alias}.createdAt`, 'desc');

				return (await knex.raw(sq.toString())).rows || (await sq);
			}
			case MultiORMEnum.TypeORM: {
				const query = this.typeOrmOrganizationTeamRepository.createQueryBuilder('organization_team');
				query.innerJoin(
					`organization_team_employee`,
					`team_member`,
					p('"team_member"."organizationTeamId" = "organization_team"."id"')
				);

				query.select([
					p(`"${query.alias}"."id" AS "team_id"`),
					p(`"${query.alias}"."name" AS "team_name"`),
					p(`"${query.alias}"."logo" AS "team_logo"`),
					p(`COALESCE(COUNT("team_member"."id"), 0) AS "team_member_count"`),
					p(`"${query.alias}"."profile_link" AS "profile_link"`),
					p(`"${query.alias}"."prefix" AS "prefix"`)
				]);

				query.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
				query.andWhere(p(`"${query.alias}"."isActive" = :isActive`), { isActive: true });
				query.andWhere(p(`"${query.alias}"."isArchived" = :isArchived`), { isArchived: false });

				// Sub Query to get only assigned teams for specific organizations
				const orgSubQuery = (cb: SelectQueryBuilder<OrganizationTeam>): string => {
					const subQuery = cb
						.subQuery()
						.select(p('"user_organization"."organizationId"'))
						.from('user_organization', 'user_organization');
					subQuery.andWhere(p(`"${subQuery.alias}"."isActive" = :isActive`), { isActive: true });
					subQuery.andWhere(p(`"${subQuery.alias}"."isArchived" = :isArchived`), { isArchived: false });
					subQuery.andWhere(p(`"${subQuery.alias}"."userId" = :userId`), { userId });
					subQuery.andWhere(p(`"${subQuery.alias}"."tenantId" = :tenantId`), { tenantId });
					return subQuery.distinct(true).getQuery();
				};

				// Sub Query to get only assigned teams for specific organizations
				query.andWhere((cb: SelectQueryBuilder<OrganizationTeam>) => {
					return p(`"${query.alias}"."organizationId" IN ` + orgSubQuery(cb));
				});

				// Only teams of an organization that is not soft deleted, whatever the state of the team's own row
				query.andWhere((cb: SelectQueryBuilder<OrganizationTeam>) => {
					const liveOrganizations = cb
						.subQuery()
						.select(p('"organization"."id"'))
						.from('organization', 'organization')
						.where(p('"organization"."deletedAt" IS NULL'));
					return p(`"${query.alias}"."organizationId" IN ` + liveOrganizations.getQuery());
				});

				// Sub Query to get only assigned teams for a specific employee for specific tenant
				query.andWhere((cb: SelectQueryBuilder<OrganizationTeam>) => {
					const subQuery = cb
						.subQuery()
						.select(p('"organization_team_employee"."organizationTeamId"'))
						.from('organization_team_employee', 'organization_team_employee');
					subQuery.andWhere(p(`"${subQuery.alias}"."isActive" = :isActive`), { isActive: true });
					subQuery.andWhere(p(`"${subQuery.alias}"."isArchived" = :isArchived`), { isArchived: false });
					subQuery.andWhere(p(`"${subQuery.alias}"."tenantId" = :tenantId`), { tenantId });

					if (isNotEmpty(employeeId)) {
						subQuery.andWhere(p(`"${subQuery.alias}"."employeeId" = :employeeId`), { employeeId });
					}

					// Sub Query to get only assigned teams for specific organizations
					subQuery.andWhere((cb: SelectQueryBuilder<OrganizationTeam>) => {
						return p(`"${subQuery.alias}"."organizationId" IN ` + orgSubQuery(cb));
					});

					return p(`"${query.alias}"."id" IN ` + subQuery.distinct(true).getQuery());
				});

				query.addGroupBy(p(`"${query.alias}"."id"`));
				query.orderBy(p(`"${query.alias}"."createdAt"`), 'DESC');

				return await query.getRawMany();
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
	}

	/**
	 * Creates workspace response objects for a list of users.
	 *
	 * @param {Object} params - The parameters.
	 * @param {IUser[]} params.users - The list of users.
	 * @param {string} params.email - The email address.
	 * @param {string} params.code - The code for workspace signin.
	 * @param {boolean} params.includeTeams - Flag to include teams in the response.
	 * @returns {Promise<IUserSigninWorkspaceResponse>} A promise that resolves to the workspace response.
	 */
	private async createUserSigninWorkspaceResponse({
		users,
		email,
		code,
		includeTeams,
		holdsAddress
	}: {
		users: IUser[];
		email: string;
		code: string;
		includeTeams: boolean;
		holdsAddress: boolean;
	}): Promise<IUserSigninWorkspaceResponse> {
		// The accounts whose sign-in will ask for a two-factor code, read once for the whole list
		const askingForCode = await this.usersAskingForTwoFactorCode(users.map((user: IUser) => user.id));

		// Build all workspace responses concurrently — each user is independent
		const workspaces = await Promise.all(
			users.map((user: IUser) =>
				this.createWorkspace(user, code, includeTeams, askingForCode.has(user.id), holdsAddress)
			)
		);

		return {
			workspaces,
			confirmed_email: email,
			show_popup: workspaces.length > 1,
			total_workspaces: workspaces.length
		};
	}

	/**
	 * Creates a workspace response object for a given user.
	 *
	 * @param user The user object of type IUser.
	 * @param code The code used for generating the user token.
	 * @param includeTeams Flag indicating whether to include team information in the response.
	 * @param asksForCode Whether signing in to this workspace asks for a two-factor code (said only when it does).
	 * @param holdsAddress Whether the person proved they hold the address, which the session then carries.
	 * @returns A promise that resolves to the workspace response object of type IWorkspaceResponse.
	 */
	private async createWorkspace(
		user: IUser,
		code: string,
		includeTeams: boolean,
		asksForCode = false,
		holdsAddress = false
	): Promise<IWorkspaceResponse> {
		const tenantId = user.tenant ? user.tenantId : null;
		const employeeId = await this.employeeService.findEmployeeIdByUserId(user.id);

		const workspace: IWorkspaceResponse = {
			user: this.createUserObject(user),
			token: this.generateToken(user, code, holdsAddress)
		};
		if (asksForCode) {
			workspace.twoFactorRequired = true;
		}

		if (includeTeams) {
			try {
				const teams = await this.getTeamsForUser(tenantId, user.id, employeeId);
				// Raw rows skip the subscribers: a stored dummyimage.com logo is replaced by the API's own placeholder here.
				workspace['current_teams'] = teams.map((team) => ({
					...team,
					team_logo: withoutDummyImageHost(team['team_logo'])
				}));
			} catch (error) {
				this.logger.error(`Error while getting specific teams for specific tenant: ${error?.message}`);
				// Optionally, you might want to handle the error more explicitly here.
			}
		}

		return workspace;
	}

	/**
	 * Creates a new User object from a given IUser object.
	 *
	 * @param user The IUser object to be transformed.
	 * @returns A new User object with properties mapped from the IUser object.
	 */
	private createUserObject(user: IUser): User {
		return new User({
			id: user.id,
			email: user.email || null, // Sets email to null if it's undefined
			name: user.name || null, // Sets name to null if it's undefined
			imageUrl: user.imageUrl || null, // Sets imageUrl to null if it's undefined
			lastTeamId: user.lastTeamId || null, // Sets lastTeam id to null if it's undefined
			lastLoginAt: user.lastLoginAt || null, // Sets last logout timestamp to null if it's undefined
			tenant: user.tenant
				? new Tenant({
						id: user.tenant.id, // Assuming tenantId is a direct property of tenant
						name: user.tenant.name || '', // Defaulting to an empty string if name is undefined
						logo: user.tenant.logo || '' // Defaulting to an empty string if logo is undefined
					})
				: null // Sets tenant to null if user.tenant is undefined
		});
	}

	/**
	 * Whether the caller may reach the other accounts that share their e-mail address: only once the
	 * address on their own account is confirmed.
	 *
	 * The workspace routes (`GET /auth/workspaces`, `POST /auth/switch-workspace`) find those accounts by
	 * the caller's CURRENT address, and a user sets their own address through `PUT /user/:id` (an admin,
	 * any user's of their tenant). The new address is stored unconfirmed — `emailVerifiedAt` is cleared
	 * with it (UserService.moveToUnconfirmedAddress) — so without this check anyone could type another
	 * person's address into a profile they control and be handed that person's accounts, in every tenant,
	 * with their tokens. A confirmation only counts for an address its owner received mail at: the
	 * confirmation link or code, or a password reset by e-mail. An accepted invitation confirms the address
	 * in its own workspace only, since whoever sent it can open its link too.
	 *
	 * A magic sign-in code does not record one. It unlocks EVERY account that holds the address, including
	 * one someone else created with it in a tenant they run (and holds the password of): counting the
	 * owner's next sign-in as a confirmation of all of them would hand that account the owner's workspaces.
	 * An unconfirmed caller still reaches them all by signing in with a code, which lists every workspace; the
	 * session it opens carries that proof, for itself only (see session-address-proof.ts).
	 *
	 * @param user - The authenticated caller, as loaded for this request.
	 * @returns Whether the caller's address is confirmed, or their session was opened by someone who proved it.
	 */
	private sharesProvenAddress(user: IUser): boolean {
		return holdsProvenAddress(user) || sessionProvesAddress(user);
	}

	/**
	 * Get all workspaces (tenants) that the current authenticated user has access to.
	 *
	 * @param includeTeams Flag indicating whether to include team information in the response.
	 * @returns A promise that resolves to the user signin workspace response.
	 */
	async getUserWorkspaces(includeTeams = false): Promise<IUserSigninWorkspaceResponse> {
		// Each workspace carries a sign-in token that `/auth/signin.workspace` exchanges for a first-party session
		assertFirstPartyRequest('Listing workspaces');

		try {
			// Get the current authenticated user
			const currentUser = RequestContext.currentUser();

			if (!currentUser || !currentUser.email) {
				throw new UnauthorizedException('User not authenticated');
			}

			const email = currentUser.email;

			// Find all users with the same email across different tenants using Multi-ORM pattern.
			// Another account that shares the address is reached only by a caller who has proved they hold
			// it (see sharesProvenAddress): until then, the caller's own account is the only workspace.
			const sharesAddress = this.sharesProvenAddress(currentUser);
			let users: User[];

			const options = {
				where: {
					email,
					isActive: true,
					isArchived: false,
					tenantId: Not(IsNull()),
					...(sharesAddress ? {} : { id: currentUser.id })
				},
				relations: { tenant: true },
				order: { createdAt: 'DESC' as const }
			};

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const { where, mikroOptions } = parseTypeORMFindToMikroOrm<User>(options);
					users = (await this.mikroOrmUserRepository.find(where, mikroOptions)) as User[];
					break;
				}
				case MultiORMEnum.TypeORM: {
					users = await this.typeOrmUserRepository.find(options);
					break;
				}
				default:
					throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
			}

			users = accountsOfAddress(users, email);

			if (users.length === 0) {
				throw new UnauthorizedException('No workspaces found for user');
			}

			// Create workspace response using existing logic
			const response: IUserSigninWorkspaceResponse = await this.createUserSigninWorkspaceResponse({
				users: users.map((user) => this.serialize(user)),
				code: '', // Empty code - not needed for authenticated workspace retrieval
				email,
				includeTeams,
				holdsAddress: sharesAddress
			});

			// The apps cannot tell it from the user: an invited account counts as verified in its own workspace
			if (!sharesAddress) {
				response.awaitsAddressConfirmation = true;
				response.canSendConfirmationLink = await this.emailConfirmationService.isEmailVerificationEnabled();
			}

			return response;
		} catch (error) {
			this.logger.error(`Error while getting user workspaces: ${error?.message}`);
			throw new UnauthorizedException('Failed to retrieve user workspaces');
		}
	}

	/**
	 * Switch the current user to a different workspace (tenant).
	 *
	 * @param tenantId The ID of the tenant to switch to.
	 * @returns A promise that resolves to the authentication response with new tokens or null if switching fails.
	 * @throws UnauthorizedException when user is not authenticated or doesn't have access to the workspace.
	 * @throws NotFoundException when the target workspace doesn't exist.
	 */
	async switchWorkspace(tenantId: ID): Promise<IAuthResponse | null> {
		// The switch mints a first-party token pair
		assertFirstPartyRequest('Switching workspace');

		try {
			// Get the current authenticated user
			const currentUser = RequestContext.currentUser();
			if (!currentUser || !currentUser.email) {
				throw new UnauthorizedException('User not authenticated');
			}

			const email = currentUser.email;

			// Find the user in the target tenant using Multi-ORM pattern
			let user: User;

			// Another account that shares the address is reached only by a caller who has proved they hold
			// it (see sharesProvenAddress): until then, the caller can only switch to their own account.
			const where = {
				email,
				tenantId,
				isActive: true,
				isArchived: false,
				...(this.sharesProvenAddress(currentUser) ? {} : { id: currentUser.id })
			};
			const relations = { role: true, tenant: true };

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const parsed = parseTypeORMFindToMikroOrm<User>({ where, relations });
					user = (await this.mikroOrmUserRepository.findOne(parsed.where, parsed.mikroOptions)) as User;
					break;
				}
				case MultiORMEnum.TypeORM: {
					user = await this.typeOrmUserRepository.findOne({ where, relations });
					break;
				}
				default:
					throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
			}

			if (!user || !isSameAddress(user.email, email)) {
				throw new UnauthorizedException('User does not have access to this workspace');
			}

			// Retrieve the employee details associated with the user in the TARGET workspace.
			// We cannot use employeeService.findOneByUserId() here because TenantAwareCrudService
			// forcefully applies RequestContext.currentUser().tenantId, which is still the OLD workspace
			// during a switch. Instead, query the repository directly with the explicit target tenantId.
			let employee: Employee | null = null;
			const employeeWhere = { userId: user.id, tenantId, isActive: true, isArchived: false };
			const employeeRelations = { organization: true };

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const parsed = parseTypeORMFindToMikroOrm<Employee>({
						where: employeeWhere,
						relations: employeeRelations
					});
					employee = (await this.mikroOrmEmployeeRepository.findOne(
						parsed.where,
						parsed.mikroOptions
					)) as Employee;
					break;
				}
				case MultiORMEnum.TypeORM: {
					employee = await this.typeOrmEmployeeRepository.findOne({
						where: employeeWhere,
						relations: employeeRelations
					});
					break;
				}
				default:
					throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
			}

			const holdsAddress = this.sharesProvenAddress(currentUser);

			// The account of the other workspace has two-factor authentication on: its session waits for its code, as a
			// sign-in into it would (`POST /auth/two-factor/verify` issues it).
			if (await this.asksForTwoFactorCode(user.id)) {
				throw twoFactorRequiredFor({
					userId: user.id,
					email: user.email,
					tenantId: user.tenantId ?? null,
					lastOrganizationId: employee?.organizationId,
					holdsAddress
				});
			}

			// The new session keeps the proof, so the person can switch back
			if (holdsAddress) {
				proveAddressForSession(user);
			}

			// Determine organization context for tokens. The stored organization counts only while the user is
			// still a member of it in the target workspace; a stale one is replaced (see
			// `resolveStoredOrganizationId`).
			const organizationId = employee?.organizationId || (await this.resolveStoredOrganizationId(user, tenantId));

			// Generate new access and refresh tokens for the target workspace
			const [access_token, refresh_token] = await Promise.all([
				this.getJwtAccessToken(user, organizationId),
				this.getJwtRefreshToken(user, organizationId)
			]);

			// Store the current refresh token with the user.
			// We cannot use userService.setCurrentRefreshToken() here because TenantAwareCrudService.update()
			// runs a findOneByWhereOptions guard scoped to RequestContext.currentTenantId() (the OLD workspace),
			// which won't find a user whose tenantId is the TARGET workspace. Update directly via repository.
			const hashedRefreshToken = refresh_token
				? await this.passwordHashService.hash(refresh_token)
				: refresh_token;

			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					await this.mikroOrmUserRepository.nativeUpdate(
						{ id: user.id, tenantId },
						{ refreshToken: hashedRefreshToken }
					);
					break;
				case MultiORMEnum.TypeORM:
					await this.typeOrmUserRepository.update(
						{ id: user.id, tenantId },
						{ refreshToken: hashedRefreshToken }
					);
					break;
			}

			// Update the last login timestamp
			await this.userService.setUserLastLoginTimestamp(user.id);

			// Return the authentication response
			return {
				user: new User({
					...this.serialize(user),
					...(employee && { employee })
				}),
				token: access_token,
				refresh_token: refresh_token
			};
		} catch (error) {
			// The other workspace's account asks for its two-factor code: the answer says so.
			if (error instanceof TwoFactorRequiredException) {
				throw error;
			}

			this.logger.error(`Error while switching workspace: ${error?.message}`);

			// Re-throw known exceptions for better error handling in the frontend
			if (error instanceof UnauthorizedException) {
				throw error;
			}

			// For unexpected errors, return null to maintain backward compatibility
			return null;
		}
	}

	/**
	 * Opens another workspace for the signed-in person (ever-co/ever-teams#5025), without signing them out of the one
	 * they are in. Answers the account the workspace is created with, as a workspace sign-in token: the app exchanges it
	 * at `/auth/signin.workspace`, then creates the tenant, the organization, the employee and the first team through
	 * the routes a sign-up uses, and switches to it.
	 *
	 * The account is the caller's address in no tenant yet: active, its address proven like the caller's, and without
	 * a password, so a password sign-in never lands on it before it has a workspace (it is reached by the workspace
	 * switch, an e-mail code or a social sign-in). Only a caller whose address is proven may open one: only they reach
	 * the other workspaces of that address (see sharesProvenAddress). An account an earlier attempt left without a
	 * workspace is answered again rather than another one created, its address proven if it was not yet.
	 *
	 * The lookup, the insert and the proof run in one transaction holding the address's lock: two overlapping openings
	 * (a retry sent before the first answer) never both create an account, and no account is kept without its proof.
	 *
	 * @throws ForbiddenException for a third-party application token or an API-token session, or an unproven address.
	 * @throws UnauthorizedException without a signed-in user.
	 * @throws ConflictException when another opening for the address keeps its lock (MySQL, after 10 seconds).
	 * @throws ForbiddenException with `checkoutUrl` where the sign-up has a paywall and the address holds no entitlement.
	 */
	async openWorkspace(): Promise<IWorkspaceOpening> {
		// The answer is a token that signs in as the new account
		assertFirstPartyRequest('Opening a workspace');

		const current = RequestContext.currentUser();
		if (!current?.id) {
			throw new UnauthorizedException();
		}
		// The caller's own record, for the address and its proof: the request's user may be a cached subset
		const caller = await this.findActiveUser({
			id: current.id,
			tenantId: current.tenantId ?? RequestContext.currentTenantId()
		});
		if (!caller?.email) {
			throw new UnauthorizedException();
		}
		// The new account is recorded as confirmed for good, so the caller's own must be: a session's proof is not enough
		if (!holdsProvenAddress(caller)) {
			throw new ForbiddenException(WORKSPACE_ADDRESS_UNPROVEN_MESSAGE);
		}
		await this.assertWorkspaceEntitlement(caller.email);

		const account = await this.withWorkspaceOpeningLock(caller.email, async (accounts) => {
			const unfinished = await accounts.findUnfinished(caller.email);
			if (!unfinished || !isSameAddress(unfinished.email, caller.email)) {
				return await accounts.create(caller);
			}
			// Left by an earlier attempt or another flow without its proof: the workspace set up on it would not reach
			// the person's other workspaces (see sharesProvenAddress)
			if (!unfinished.emailVerifiedAt) {
				await accounts.proveAddress(unfinished, caller.emailVerifiedAt);
			}
			return unfinished;
		});
		return { email: account.email, token: this.generateToken(account, '') };
	}

	/** One active user matching `where`, the most recent first, read on the configured ORM. */
	private async findActiveUser(where: Record<string, unknown>): Promise<User | null> {
		const options = {
			where: { ...where, isActive: true, isArchived: false },
			order: { createdAt: 'DESC' as const }
		};
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const parsed = parseTypeORMFindToMikroOrm<User>(options as never);
				return ((await this.mikroOrmUserRepository.findOne(parsed.where, parsed.mikroOptions)) as User) ?? null;
			}
			case MultiORMEnum.TypeORM:
				return (await this.typeOrmUserRepository.findOne(options as never)) ?? null;
			default:
				throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
		}
	}

	/**
	 * Where the sign-up has a paywall (`isSignupPaywallEnabled`), refuses the opening to an address without an
	 * entitlement to the product, with the sign-up's own answer (SubscriptionRequiredGuard): 403 and the checkout to buy
	 * it. A new workspace is a new tenant, which is what the paywall is for. As for the sign-up, Stripe not answering
	 * lets it through.
	 *
	 * @throws ForbiddenException with `checkoutUrl` when the address holds no entitlement.
	 */
	private async assertWorkspaceEntitlement(email: string): Promise<void> {
		if (!this.stripeSubscriptionService?.isSignupPaywallEnabled()) {
			return;
		}
		const entitlement = await this.stripeSubscriptionService.getEntitlement(email);
		if (entitlement === EntitlementResult.NOT_ENTITLED) {
			throw new ForbiddenException({
				statusCode: 403,
				message: WORKSPACE_SUBSCRIPTION_REQUIRED_MESSAGE,
				checkoutUrl: paywallCheckoutUrl(email)
			});
		}
	}

	/** Openings of a workspace running in this process, by address: each waits for the one before it to settle. */
	private static readonly workspaceOpenings = new Map<string, Promise<unknown>>();

	/**
	 * Runs `work` alone for the address, in one transaction, so that two overlapping openings never both create an
	 * account and an account is never committed without its proven address:
	 *
	 * - in this process, the openings of one address run one after the other;
	 * - Postgres: a transaction-scoped advisory lock on the address, which the other API pods wait for too;
	 * - MySQL: a named lock (`GET_LOCK`) taken on the transaction's own connection before it starts, and released
	 *   after it ends;
	 * - SQLite and MikroORM: the process's own order (these setups run a single API process).
	 *
	 * The lock is named after a digest of the address, never the address itself.
	 */
	private async withWorkspaceOpeningLock<T>(
		email: string,
		work: (accounts: WorkspaceAccounts) => Promise<T>
	): Promise<T> {
		const key = email.trim().toLowerCase();
		const previous = AuthService.workspaceOpenings.get(key) ?? Promise.resolve();
		const run = previous.then(() => this.inWorkspaceOpeningTransaction(key, work));
		const settled = run.catch(() => undefined);
		AuthService.workspaceOpenings.set(key, settled);
		try {
			return await run;
		} finally {
			if (AuthService.workspaceOpenings.get(key) === settled) {
				AuthService.workspaceOpenings.delete(key);
			}
		}
	}

	/** `work` in a transaction holding the address's database lock where the database has one. */
	private async inWorkspaceOpeningTransaction<T>(
		key: string,
		work: (accounts: WorkspaceAccounts) => Promise<T>
	): Promise<T> {
		const lockName = `workspace-opening:${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmUserRepository
					.getEntityManager()
					.transactional(async (em) => await work(this.mikroOrmWorkspaceAccounts(em)));
			case MultiORMEnum.TypeORM: {
				const dataSource = this.typeOrmUserRepository.manager.dataSource;
				const type = dataSource.options.type;
				if (type === 'mysql') {
					return await this.withMysqlNamedLock(dataSource, `gauzy:${lockName}`, (manager) =>
						work(this.typeOrmWorkspaceAccounts(manager))
					);
				}
				return await dataSource.transaction(async (manager) => {
					if (type === 'postgres') {
						await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockName]);
					}
					return await work(this.typeOrmWorkspaceAccounts(manager));
				});
			}
			default:
				throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
		}
	}

	/**
	 * `work` in a transaction on a connection of its own holding the MySQL named lock `name`: taken before the
	 * transaction starts, so that its snapshot sees what the previous holder committed, and released after it ends.
	 *
	 * @throws ConflictException when the lock is not free within 10 seconds.
	 */
	private async withMysqlNamedLock<T>(
		dataSource: DataSource,
		name: string,
		work: (manager: EntityManager) => Promise<T>
	): Promise<T> {
		const runner = dataSource.createQueryRunner();
		await runner.connect();
		try {
			const [row] = await runner.query('SELECT GET_LOCK(?, 10) AS `acquired`', [name]);
			if (Number(row?.acquired) !== 1) {
				throw new ConflictException(WORKSPACE_OPENING_IN_PROGRESS_MESSAGE);
			}
			try {
				await runner.startTransaction();
				try {
					const result = await work(runner.manager);
					await runner.commitTransaction();
					return result;
				} catch (error) {
					await runner.rollbackTransaction();
					throw error;
				}
			} finally {
				await runner.query('SELECT RELEASE_LOCK(?)', [name]);
			}
		} finally {
			await runner.release();
		}
	}

	/** The address's accounts, on a TypeORM transaction's entity manager. */
	private typeOrmWorkspaceAccounts(manager: EntityManager): WorkspaceAccounts {
		const users = manager.getRepository<User>(this.typeOrmUserRepository.target);
		const proveAddress = async (account: User, provenAt: Date) => {
			await users.update({ id: account.id }, { emailVerifiedAt: provenAt });
			account.emailVerifiedAt = provenAt;
		};
		return {
			findUnfinished: async (email) =>
				(await users.findOne({ where: unfinishedAccountWhere(email), order: { createdAt: 'DESC' } })) ?? null,
			create: async (caller) => {
				const account = await users.save(users.create(workspaceAccountFieldsOf(caller)));
				await proveAddress(account, caller.emailVerifiedAt);
				this.logger.log(`Workspace account opened for user ${caller.id}`);
				return account;
			},
			proveAddress
		};
	}

	/** The address's accounts, on a MikroORM transaction's entity manager. */
	private mikroOrmWorkspaceAccounts(em: MikroOrmEntityManager): WorkspaceAccounts {
		const proveAddress = async (account: User, provenAt: Date) => {
			await em.nativeUpdate(User, { id: account.id } as never, { emailVerifiedAt: provenAt } as never);
			account.emailVerifiedAt = provenAt;
		};
		return {
			findUnfinished: async (email) => {
				const { where, mikroOptions } = parseTypeORMFindToMikroOrm<User>({
					where: unfinishedAccountWhere(email),
					order: { createdAt: 'DESC' }
				} as never);
				const found = await em.findOne(User, where, mikroOptions as never);
				return found ? (this.serialize(found) as User) : null;
			},
			create: async (caller) => {
				const entity = em.create(User, workspaceAccountFieldsOf(caller) as never);
				await em.persist(entity).flush();
				const account = this.serialize(entity) as User;
				await proveAddress(account, caller.emailVerifiedAt);
				this.logger.log(`Workspace account opened for user ${caller.id}`);
				return account;
			},
			proveAddress
		};
	}

	/**
	 * Switch the current user to a different organization within the same workspace.
	 *
	 * @param organizationId The ID of the organization to switch to.
	 * @returns A promise that resolves to the authentication response with new tokens or null if switching fails.
	 * @throws UnauthorizedException when user is not authenticated or doesn't have access to the organization.
	 */
	async switchOrganization(organizationId: ID): Promise<IAuthResponse | null> {
		// The switch mints a first-party token pair, and an app stays in the organization it was approved in
		assertFirstPartyRequest('Switching organization');

		try {
			// Get the current authenticated user
			const currentUser = RequestContext.currentUser();
			if (!currentUser || !currentUser.id) {
				throw new UnauthorizedException('User not authenticated');
			}

			const tenantId = RequestContext.currentTenantId();
			if (!tenantId) {
				throw new UnauthorizedException('Tenant context not found');
			}

			// Verify the user has access to this organization
			const userOrganization = await this.userOrganizationService.findOneByOptions({
				where: {
					userId: currentUser.id,
					organizationId,
					tenantId,
					isActive: true,
					isArchived: false
				}
			});

			if (!userOrganization) {
				throw new UnauthorizedException('User does not have access to this organization');
			}

			// Retrieve the user with role permissions
			let user: User;

			const where = {
				id: currentUser.id,
				tenantId,
				isActive: true,
				isArchived: false
			};
			const relations = { role: { rolePermissions: true } };

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const parsed = parseTypeORMFindToMikroOrm<User>({ where, relations });
					user = (await this.mikroOrmUserRepository.findOne(parsed.where, parsed.mikroOptions)) as User;
					break;
				}
				case MultiORMEnum.TypeORM: {
					user = await this.typeOrmUserRepository.findOne({ where, relations });
					break;
				}
				default:
					throw new Error(`Method not implemented for ORM type: ${this.ormType}`);
			}

			if (!user) {
				throw new UnauthorizedException('User not found');
			}

			// Retrieve the employee details for the target organization. The token still names the organization being
			// left, so the read is made outside the organization boundary; the membership checked above is what lets
			// the caller reach the organization switched to.
			const employee = await runOutsideOrganizationBoundary(() =>
				this.employeeService.findOneByUserId(user.id, organizationId)
			);

			// Check if the employee is active and not archived (if employee exists)
			if (employee && (!employee.isActive || employee.isArchived)) {
				throw new UnauthorizedException('Employee account is not active in this organization');
			}

			// Update user's last organization and reflect it in the user object
			await this.userService.update(user.id, { lastOrganizationId: organizationId });
			user.lastOrganizationId = organizationId;

			// Generate new access and refresh tokens with the new organization context
			const [access_token, refresh_token] = await Promise.all([
				this.getJwtAccessToken(user, organizationId),
				this.getJwtRefreshToken(user, organizationId)
			]);

			// Store the current refresh token with the user
			await this.userService.setCurrentRefreshToken(refresh_token, user.id);

			// Return the authentication response
			return {
				user: new User({
					...this.serialize(user),
					...(employee && { employee })
				}),
				token: access_token,
				refresh_token: refresh_token
			};
		} catch (error) {
			this.logger.error(`Error while switching organization: ${error?.message}`);

			// Re-throw known exceptions for better error handling in the frontend
			if (error instanceof UnauthorizedException) {
				throw error;
			}

			// For unexpected errors, return null to maintain backward compatibility
			return null;
		}
	}

	/**
	 * Logs out the user by revoking the provided refresh token.
	 *
	 * This function attempts to revoke the refresh token associated with the user.
	 * It also removes the refresh token from the user's record in the database. Any errors during these operations
	 * are logged but do not prevent the logout process from completing.
	 *
	 * @param refreshToken The refresh token to be revoked. This is optional as the function will attempt to revoke the current access token regardless.
	 */
	public async logout(refreshToken?: string): Promise<void> {
		const reason = 'User initiated logout';
		const currentToken = RequestContext.currentToken();
		const currentUserId = RequestContext.currentUserId();

		const revocations: Promise<unknown>[] = [
			this.userService.removeRefreshToken().catch((error) => {
				// Log the error but do not throw it, as we want to proceed with logout even if this fails
				Logger.error('Error while removing refresh token from user record:', error?.message);
			})
		];

		if (refreshToken) {
			revocations.push(
				this.refreshTokenService.revoke(refreshToken, reason, currentUserId).catch((error) => {
					// Log the error but do not throw it, as we want to proceed with logout even if this fails
					Logger.error('Error while revoking refresh token:', error?.message);
				})
			);
		}

		if (currentToken) {
			revocations.push(
				this.accessTokenService.revoke(currentToken, reason, currentUserId).catch((error) => {
					// Log the error but do not throw it, as we want to proceed with logout even if this fails
					Logger.error('Error while revoking access token:', error?.message);
				})
			);
		}

		await Promise.allSettled(revocations);
	}
}
