import {
	Injectable,
	Logger,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
	UnauthorizedException
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { JwtPayload } from 'jsonwebtoken';
import { environment as env } from '@gauzy/config';
import { IAuthenticatedUser } from '../../core/context/types';
import { DATABASE_UNAVAILABLE_MESSAGE, isDatabaseUnavailableError } from '../../core/errors/database-unavailable';
import { credentialOfAccessToken } from '../access-token-credential';
import { AuthService } from '../auth.service';
import {
	isOAuthAppTokenScopeEnforcementEnabled,
	narrowPermissionsToOAuthAppScopes,
	readOAuthAppTokenGrant
} from '../oauth-app-scope';
import { isAccessTokenPayload, JWT_ALGORITHMS } from '../purpose-token';
import { embedCredentialIdOf, narrowPermissionsToEmbedToken } from '../../embed/embed-session';
import { EmployeeService } from '../../employee/employee.service';
import { RoleAuthorizationService } from '../../role/role-authorization.service';
import { UserOrganizationService } from '../../user-organization/user-organization.services';
import { AccessTokenService } from '../../access-token/access-token.service';
import { IToken, TokenStatus } from '../../token/interfaces';
import { readSessionClaims } from '../user-session/user-session-claims';
import { isSignedOutSessionToken } from '../user-session/user-session-revocation';
import { AuthenticatedUserCache } from './authenticated-user-cache';

/** How often a request records the use of its access token: the session list's last activity is this accurate. */
export const ACCESS_TOKEN_USE_RESOLUTION_MS = 5 * 60 * 1000;

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
	private readonly logger = new Logger(JwtStrategy.name);
	public loggingEnabled: boolean = false;

	/** The validated contexts of recently seen tokens (see {@link AuthenticatedUserCache}). */
	private readonly authenticatedUsers: AuthenticatedUserCache;

	constructor(
		private readonly _authService: AuthService,
		private readonly _employeeService: EmployeeService,
		private readonly _userOrganizationService: UserOrganizationService,
		private readonly _roleAuthorizationService: RoleAuthorizationService,
		@Optional() authenticatedUsers?: AuthenticatedUserCache,
		// AuthModule always provides it (it imports AccessTokenModule); without it the signed-out-session check is skipped.
		@Optional() private readonly _accessTokenService?: AccessTokenService
	) {
		super({
			jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
			secretOrKey: env.JWT_SECRET,
			algorithms: JWT_ALGORITHMS
		});
		this.authenticatedUsers = authenticatedUsers ?? new AuthenticatedUserCache();
	}

	/**
	 * Validates the JWT payload.
	 *
	 * Passport contract (`@nestjs/passport`'s `PassportStrategy` mixin): the value returned here is handed
	 * to passport as the authenticated user, and a thrown exception is handed to it as the error. The mixin
	 * owns passport's `done` callback and calls it exactly once with the outcome; this method must not
	 * call it too. It used to — `done(null, user)` and then an implicit `return undefined` — so every
	 * authenticated request reported to passport twice: a success, then a `fail()` that Nest's AuthGuard
	 * answered by constructing and throwing an `UnauthorizedException` nobody would ever see, and that
	 * overwrote `request.authInfo`.
	 *
	 * @param {JwtPayload} payload - The JWT payload to validate.
	 * @returns {Promise<IAuthenticatedUser>} The authenticated user.
	 * @throws {UnauthorizedException} When the token does not authenticate a user.
	 * @throws {ServiceUnavailableException} When the database, or a contributor to what the user holds, could not be
	 * reached to judge the token.
	 */
	async validate(payload: JwtPayload): Promise<IAuthenticatedUser> {
		let outcome: IAuthenticatedUser | UnauthorizedException;
		try {
			outcome = await this.resolveAuthenticatedUser(payload);
		} catch (error) {
			this.logger.error(`Error occurred during JWT validation: ${error?.message}`, error?.stack, 'JwtStrategy');
			// The token was never judged: the database could not be reached (pool exhausted, connection lost,
			// server restarting). A 401 would tell the client its valid token is bad, so it would drop it and
			// re-authenticate, multiplying the load that caused the outage; a 503 is retried with the same token.
			if (isDatabaseUnavailableError(error)) {
				throw new ServiceUnavailableException(DATABASE_UNAVAILABLE_MESSAGE, { cause: error });
			}
			// A contributor that says it cannot answer now has not judged the token either.
			if (this._roleAuthorizationService.hasContributors && error instanceof ServiceUnavailableException) {
				throw error;
			}
			// Logged above and kept as the cause; never sent: it can name database, DNS or TLS internals (CWE-209).
			throw new UnauthorizedException('unauthorized', { cause: error });
		}

		// A refusal decided by `resolveAuthenticatedUser` is passed on exactly as it was built, never
		// re-wrapped by the catch above, which is only for a lookup that FAILED.
		if (outcome instanceof UnauthorizedException) {
			throw outcome;
		}
		return outcome;
	}

	/**
	 * Resolves the user a JWT payload authenticates.
	 *
	 * @param payload - The JWT payload to validate.
	 * @returns The authenticated user, or the `UnauthorizedException` that refuses the token. A refusal is
	 * RETURNED rather than thrown, so that `validate` can tell it apart from a lookup that threw.
	 */
	private async resolveAuthenticatedUser(payload: JwtPayload): Promise<IAuthenticatedUser | UnauthorizedException> {
		const { id, thirdPartyId, employeeId, organizationId, tenantId } = payload;

		if (this.loggingEnabled) {
			this.logger.debug(`Validate JWT payload for user: ${payload?.id}`);
		}

		// An access token identifies its user by `id` (or `thirdPartyId`). Other JWTs are signed
		// with the same JWT_SECRET but carry no such claim (invite, estimate, team-join,
		// appointment, magic-code tokens); a lookup by an undefined id used to fall through to
		// the FIRST user in the table, so such a token authenticated as that user. Reject them here.
		if (!id && !thirdPartyId) {
			return new UnauthorizedException('unauthorized');
		}

		// A purpose-typed token (password reset, workspace sign-in, ...) is not an access token even
		// when it carries an `id`: the password-reset token does (GHSA-28wv-vrxj-rp4q).
		if (!isAccessTokenPayload(payload)) {
			return new UnauthorizedException('unauthorized');
		}

		// A session its user signed out from another session ends at its next request (ever-co/ever-gauzy#11921). Read
		// on every request, outside the validated-context cache, which two sessions of one user share.
		if (await this.isSignedOutSession(payload)) {
			return new UnauthorizedException('unauthorized');
		}

		// Revoking a third-party app ends the tokens it already holds, not only the next ones
		const appClientId = readOAuthAppTokenGrant(payload)?.clientId;
		if (appClientId && !(await this._authService.isOAuthAppActive(appClientId))) {
			return new UnauthorizedException('unauthorized');
		}

		// The rest reads the database. A context validated moments ago for the same claims is reused, and
		// concurrent requests with the same claims share one lookup (JWT_AUTHENTICATED_USER_TTL_MS; 0 judges every
		// request afresh). Only a context that authenticated is reused: a refusal is never remembered.
		//
		// With a contributor bound (`AUTHORIZATION_STATE_CONTRIBUTORS`) nothing is reused: what the user holds may then
		// depend on the credential, which the claims do not name, and a changed grant applies at the next request.
		const outcome = this._roleAuthorizationService.hasContributors
			? await this.loadAuthenticatedUser(payload)
			: await this.authenticatedUsers.resolve({ id, thirdPartyId, employeeId, organizationId, tenantId }, () =>
					this.loadAuthenticatedUser(payload)
				);

		// Applied to this request's own user, after the shared context is resolved: the cache is keyed by the claims
		// above, which an OAuth-app or embed token and a first-party token of the same user can share, so the context
		// it keeps is never the narrowed one (each caller gets a copy).
		const granted = this.applyOAuthAppGrant(outcome, payload);
		return this.applyEmbedGrant(granted, payload);
	}

	/**
	 * Whether the access token belongs to a session its user signed out. Two indexed reads, made together: the
	 * sign-out marker of the session the payload names (`token/shared/session-sign-out-marker.ts`), and the token's
	 * stored record, named by the id it carries (`user-session-revocation.ts`). The marker refuses every token of the
	 * session, one minted after the sign-out included, whatever its own record says. A token carrying neither claim
	 * (minted before them) and a token the store does not hold are judged as before. An active token gets its use
	 * recorded, at most every {@link ACCESS_TOKEN_USE_RESOLUTION_MS}, for the session list's last activity.
	 *
	 * @param payload - The verified access-token payload.
	 * @returns True when the token's session was signed out.
	 */
	private async isSignedOutSession(payload: JwtPayload): Promise<boolean> {
		if (!this._accessTokenService) {
			return false;
		}

		const [isMarked, stored] = await Promise.all([this.isMarkedSession(payload), this.storedAccessToken(payload)]);
		if (isMarked) {
			return true;
		}
		if (!stored) {
			return false;
		}
		if (isSignedOutSessionToken(stored)) {
			return true;
		}
		this.recordUse(stored);
		return false;
	}

	/**
	 * @param payload - The verified access-token payload.
	 * @returns Whether the session the token names carries a sign-out marker; false for a token naming no session.
	 */
	private async isMarkedSession(payload: JwtPayload): Promise<boolean> {
		const session = readSessionClaims(payload);
		const userId = payload.id;
		const namesSession = !!session && typeof userId === 'string' && userId.length > 0;
		if (!namesSession) {
			return false;
		}
		return this._accessTokenService.isSessionSignedOut(userId, session.sessionId);
	}

	/**
	 * @param payload - The verified access-token payload.
	 * @returns The token's stored record; null for a token without a stored id, or one the store does not hold.
	 */
	private async storedAccessToken(payload: JwtPayload): Promise<IToken | null> {
		const tokenId = payload['tokenId'];
		const hasTokenId = typeof tokenId === 'string' && tokenId.length > 0;
		if (!hasTokenId) {
			return null;
		}
		return this._accessTokenService.findById(tokenId);
	}

	/**
	 * Records a use of an active token when its last recorded use is older than {@link ACCESS_TOKEN_USE_RESOLUTION_MS}.
	 * A revoked token (a logged-out one works until it expires) is not listed as a session and is never written: each
	 * write moves its version, which a session sign-out revising its revocation compares and sets on. Not awaited: the
	 * request never waits for it, and a failed write only leaves the last activity older.
	 *
	 * @param stored - The token's stored record.
	 */
	private recordUse(stored: IToken): void {
		if (stored.status !== TokenStatus.ACTIVE) {
			return;
		}
		const lastUse = new Date(stored.lastUsedAt ?? 0).getTime();
		const isStale = Date.now() - lastUse >= ACCESS_TOKEN_USE_RESOLUTION_MS;
		if (!isStale) {
			return;
		}
		this._accessTokenService.touch(stored.id).catch((error) => {
			this.logger.warn(`Could not record the use of access token ${stored.id}: ${error?.message}`);
		});
	}

	/**
	 * Holds a request authenticated by a third-party OAuth-app token to the scopes the user approved (owner decision
	 * Q12; see `auth/oauth-app-scope.ts`).
	 *
	 * The OAuth-app code exchange writes the approved scopes into the token. The permissions pinned onto the user
	 * become the role's permissions INTERSECTED with what those scopes allow, and the grant is recorded on the user, so
	 * `RequestContext.hasRoles` refuses and the permission guards narrow the permissions a route declares. A token
	 * without the claim (a first-party session, or an OAuth-app token issued before the claim existed) is left
	 * exactly as it was, and so is every token while `OAUTH_APP_TOKEN_SCOPE_ENFORCEMENT=false`.
	 *
	 * @param outcome The authenticated user (this request's own copy), or the refusal.
	 * @param payload The verified access-token payload.
	 * @returns The same outcome, narrowed for an OAuth-app token.
	 */
	private applyOAuthAppGrant(
		outcome: IAuthenticatedUser | UnauthorizedException,
		payload: JwtPayload
	): IAuthenticatedUser | UnauthorizedException {
		if (!outcome || outcome instanceof UnauthorizedException) {
			return outcome;
		}

		const grant = readOAuthAppTokenGrant(payload);
		if (!grant || !isOAuthAppTokenScopeEnforcementEnabled()) {
			// Never inherited: a user object handed out again must not keep the grant of an earlier request.
			if (outcome.oauthApp !== undefined) {
				delete outcome.oauthApp;
			}
			return outcome;
		}

		outcome.oauthApp = grant;
		// A new array: the role's permission list may be shared with the cached context and the role state cache.
		outcome.permissions = narrowPermissionsToOAuthAppScopes(outcome.permissions ?? [], grant.scopes);

		if (this.loggingEnabled) {
			this.logger.debug(`OAuth-app token of client ${grant.clientId} held to scopes: ${grant.scopes.join(' ')}`);
		}
		return outcome;
	}

	/**
	 * Holds a request authenticated by an embed token to `EMBED_TOKEN_PERMISSIONS` (`embed/embed-session.ts`), whatever
	 * its member's role: the permissions pinned onto the user become the role's INTERSECTED with them, and the
	 * credential is recorded on the user, so the permission guards narrow the permissions a route declares too. A token
	 * without the embed claims is left exactly as it was.
	 *
	 * @param outcome The authenticated user (this request's own copy), or the refusal.
	 * @param payload The verified access-token payload.
	 * @returns The same outcome, narrowed for an embed token.
	 */
	private applyEmbedGrant(
		outcome: IAuthenticatedUser | UnauthorizedException,
		payload: JwtPayload
	): IAuthenticatedUser | UnauthorizedException {
		if (!outcome || outcome instanceof UnauthorizedException) {
			return outcome;
		}

		const credentialId = embedCredentialIdOf(payload);
		if (!credentialId) {
			// Never inherited: a user object handed out again must not keep the credential of an earlier request.
			if (outcome.embedCredentialId !== undefined) {
				delete outcome.embedCredentialId;
			}
			return outcome;
		}

		outcome.embedCredentialId = credentialId;
		// A new array: the role's permission list may be shared with the cached context and the role state cache.
		outcome.permissions = narrowPermissionsToEmbedToken(outcome.permissions ?? []);
		return outcome;
	}

	/**
	 * Judges an access token against the database: the user it names, the role and permissions they hold now,
	 * and the employee and organization membership the token claims.
	 *
	 * @param payload - The JWT payload, already known to be an access token that names a user.
	 * @returns The authenticated user, or the `UnauthorizedException` that refuses the token.
	 */
	private async loadAuthenticatedUser(payload: JwtPayload): Promise<IAuthenticatedUser | UnauthorizedException> {
		const { id, thirdPartyId, employeeId, organizationId, tenantId } = payload;

		// We use this to also attach the user object to the request context.
		const user: IAuthenticatedUser = await this._authService.getAuthenticatedUser(id, thirdPartyId);

		// A token outlives the account it was issued for. Deactivating or archiving a user is an
		// off-boarding or incident-response control, and it has to end the session on the next request
		// that is judged (the next one unless JWT_AUTHENTICATED_USER_TTL_MS is set) rather than whenever the
		// token happens to expire (up to JWT_TOKEN_EXPIRATION_TIME, 24h by default). These are the exact
		// predicates (`isActive: true, isArchived: false`) that `login()`
		// and `getJwtAccessToken()` already apply at issuance, so no one who holds a token today is
		// locked out by them — and an account whose status is unknown (NULL) is refused, as it is there.
		if (!user || user.isActive !== true || user.isArchived !== false) {
			return new UnauthorizedException('unauthorized');
		}

		// Pin the role and permissions the user holds RIGHT NOW onto the request. Every
		// RequestContext.hasRoles/hasPermissions check during this request reads them instead of the
		// `role` / `permissions` claims frozen into the token, so a demotion also takes effect on the
		// next request that is judged. If the role cannot be resolved the user gets none — authorization
		// fails closed.
		await this._roleAuthorizationService.attachAuthorizationState(user, credentialOfAccessToken(payload));

		// Validate the employee/organization claims and attach them to the user.
		const contextError = await this.attachEmployeeAndOrganizationContext(user, {
			employeeId,
			organizationId,
			tenantId
		});

		if (contextError) {
			return contextError;
		}

		if (this.loggingEnabled) {
			this.logger.debug(`Getting user tenantId from JWT strategy: ${user.tenantId ?? 'undefined'}`);
		}
		return user;
	}

	/**
	 * Validate the `employeeId` / `organizationId` claims of an access token and attach them to the
	 * authenticated user.
	 *
	 * Both claims are frozen into the token at issuance, so each one is re-resolved against the
	 * database whenever the token is judged: a deactivated or archived employee record, an employee that
	 * belongs to another user or another organization, and an organization the user is no longer a member
	 * of all stop granting the context the token was minted with.
	 *
	 * The two lookups are independent — each reads only the token's claims and the user's `id` / `tenantId`,
	 * which neither of them changes — so both are issued up front and run concurrently: one database round
	 * trip of latency instead of two when a token carries both claims. Their OUTCOMES are still judged one
	 * after the other in the original order (employee record, then the cross-check, then membership), so a
	 * token that fails several checks is refused with exactly the exception it always was — including when
	 * a lookup itself throws: the employee lookup's error is still the one that propagates.
	 *
	 * A token WITHOUT an organization claim falls back to the organization stored on the user:
	 * `RequestContext.currentOrganizationId()` reads `user.lastOrganizationId`, and the organization boundary
	 * confines the request to it. That column is a preference the user's own profile writes, not a grant, so it
	 * is held to the claim's rule: it is kept only while the user is an active member of that organization,
	 * and is cleared on the request user otherwise (the request then reaches no organization, as one without a
	 * stored organization does). It is cleared rather than refused, so a stale preference never locks a user out.
	 *
	 * @param user - The authenticated user, mutated with the validated claims.
	 * @param claims - The `employeeId`, `organizationId` and `tenantId` claims of the token.
	 * @returns The `UnauthorizedException` that rejects the request, or `null` when both claims pass.
	 */
	private async attachEmployeeAndOrganizationContext(
		user: IAuthenticatedUser,
		claims: { employeeId?: string; organizationId?: string; tenantId?: string }
	): Promise<UnauthorizedException | null> {
		const { employeeId, organizationId, tenantId } = claims;

		// The organization the request falls back to when the token names none (see above).
		const storedOrganizationId = organizationId ? null : user.lastOrganizationId || null;
		const membershipOrganizationId = organizationId || storedOrganizationId;

		const employeeLookup = employeeId ? this._employeeService.findOneByIdString(employeeId) : null;
		const membershipLookup = membershipOrganizationId
			? this._userOrganizationService.findOneByOptions({
					where: {
						userId: user.id,
						organizationId: membershipOrganizationId,
						tenantId: tenantId || user.tenantId,
						isActive: true,
						isArchived: false
					}
				})
			: null;
		// The membership lookup is not awaited when the employee check refuses the token first (or its
		// lookup throws); a rejection it settles with then is moot, and must not surface as unhandled.
		membershipLookup?.catch(() => undefined);

		// Validate and assign employeeId from JWT
		let validatedEmployee = null;
		if (employeeId) {
			const employee = await employeeLookup;

			// Same reasoning as for the user above: a deactivated or archived employee record must not
			// keep granting the employee context its token was minted with.
			if (
				!employee ||
				employee.userId !== user.id ||
				employee.isActive !== true ||
				employee.isArchived !== false
			) {
				return new UnauthorizedException('unauthorized');
			}

			validatedEmployee = employee;
			user.employeeId = employeeId;
		}

		// Validate and assign organizationId from JWT
		if (organizationId) {
			// Cross-validate: if employeeId was provided, ensure it belongs to the claimed organization
			if (validatedEmployee && validatedEmployee.organizationId !== organizationId) {
				return new UnauthorizedException('Employee does not belong to the claimed organization');
			}

			const userOrganization = await membershipLookup;

			if (!userOrganization) {
				return new UnauthorizedException('User does not have access to organization');
			}

			user.lastOrganizationId = organizationId;
		} else if (storedOrganizationId) {
			// `findOneByOptions` answers a missing membership by throwing NotFoundException: that is "not a
			// member" here. Any other failure (an unreachable database included) propagates as it does for a claim.
			const userOrganization = await membershipLookup.catch((error: unknown) => {
				if (error instanceof NotFoundException) {
					return null;
				}
				throw error;
			});

			if (!userOrganization) {
				user.lastOrganizationId = null;
			}
		}

		return null;
	}
}
