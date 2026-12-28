import { environment } from '../environments/environment';
import { sanitizeErrorMessage, sanitizeForLogging } from './error-utils';
import { getAuthKey, mayShareAutoLogin } from './auth-context';
import { API_TOKEN_EXCHANGE_PATH, describeApiTokenExchangeFailure, IApiTokenExchangeFailure } from './api-token';
import { Logger } from '@nestjs/common';

const logger = new Logger('AuthManager');

interface IAuthResponse {
	user: any;
	token: string;
	refresh_token: string;
}

/** What `POST /api/auth/api-token/exchange` answers: an access token, without a refresh token */
interface IApiTokenExchangeResponse {
	token: string;
}

interface ITokenData {
	accessToken: string;
	refreshToken: string;
	expiresAt: Date;
	userId: string;
	organizationId?: string; // Add organization ID
	tenantId?: string; // Add tenant ID
	source?: 'auto-login' | 'manual';
	/** The access token came from exchanging GAUZY_API_TOKEN, so there is no refresh token */
	fromApiToken?: boolean;
}

/** The user a login belongs to, and the tenant and organization it acts in */
interface IUserScope {
	userId?: string;
	organizationId?: string;
	tenantId?: string;
}

interface IAuthState {
	tokenData: ITokenData | null;
	isLoginInProgress: boolean;
	isRefreshInProgress: boolean;
	isLogoutInProgress: boolean;
	/** Settles when the login in flight ends, whatever its outcome */
	pendingLogin: Promise<void> | null;
	pendingRefresh: Promise<boolean> | null;
}

const createAuthState = (): IAuthState => ({
	tokenData: null,
	isLoginInProgress: false,
	isRefreshInProgress: false,
	isLogoutInProgress: false,
	pendingLogin: null,
	pendingRefresh: null
});

/** A login or a refresh in flight */
interface IPendingAuth {
	/** Settles when it ends, whatever its outcome */
	settled: Promise<unknown>;
	isRefresh: boolean;
}

/** What {@link AuthManager.ensureValidTokenOnceSettled} answers */
export interface ISettledToken {
	/** No login or refresh was in flight any more when the wait ended */
	hasSettled: boolean;
	/** The caller has an access token to send */
	hasValidToken: boolean;
}

/**
 * Why the sign-in with the configured email and password gave no session, for the requests it leaves without a
 * token. Never quotes the password: neither the HTTP client's message nor the API's reason holds the request, and
 * should an answer repeat the password all the same, it is taken out.
 */
const describeConfiguredLoginFailure = (reason: string): string => {
	const password = environment.auth.password;
	const quotable = password ? reason.split(password).join('[REDACTED]') : reason;
	return `The MCP server is not signed in to the Gauzy API: the sign-in with GAUZY_AUTH_EMAIL and GAUZY_AUTH_PASSWORD failed (${quotable})`;
};

/** The longest delay a timer counts: given a longer one, it fires at once */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** How long a caller waits for a sign-in in flight when API_TIMEOUT gives requests no time limit */
const DEFAULT_SIGN_IN_WAIT_MS = 30000;

/**
 * How long a tool, or a session asked for the auto-login account, waits for a sign-in in flight (see
 * {@link AuthManager.whenSignInSettled}): as long as the request it then makes may take
 */
export const signInWaitMs = (): number => {
	const timeout = Number(environment.apiTimeout);
	return timeout > 0 ? timeout : DEFAULT_SIGN_IN_WAIT_MS;
};

/**
 * Waits for a login or a refresh in flight, for `timeoutMs` at most.
 *
 * @returns Whether it settled in that time. A rejection settles it too.
 */
const settlesWithin = (pending: Promise<unknown>, timeoutMs: number): Promise<boolean> =>
	new Promise<boolean>((resolve) => {
		// An API_TIMEOUT beyond what a timer counts would end the wait at once
		const timer = setTimeout(() => resolve(false), Math.min(timeoutMs, MAX_TIMER_DELAY_MS));
		// The wait alone does not keep the process running
		timer.unref?.();
		const settle = () => {
			clearTimeout(timer);
			resolve(true);
		};
		pending.then(settle, settle);
	});

export class AuthManager {
	private static instance: AuthManager;
	// Process-wide login: the stdio login, or on HTTP/WebSocket the GAUZY_AUTO_LOGIN account callers may fall back to
	private readonly processState: IAuthState = createAuthState();
	// Logins of HTTP/WebSocket sessions and OAuth subjects, by auth key
	private readonly keyedStates = new Map<string, IAuthState>();
	// First logins still in flight for keys with no login yet, so overlapping attempts share one guard
	private readonly pendingStates = new Map<string, IAuthState>();
	private apiClient: any;
	private hasInitialized = false;
	// Why the last exchange of GAUZY_API_TOKEN gave no access token, until one does
	private apiTokenError: string | null = null;
	// The API refused GAUZY_API_TOKEN: it is not sent again before the server restarts with a new one
	private isApiTokenRefused = false;
	// Why the last sign-in with the configured email and password gave no session, until one is tried again
	private configuredLoginError: string | null = null;

	private constructor() {}

	public static getInstance(): AuthManager {
		if (!AuthManager.instance) {
			AuthManager.instance = new AuthManager();
		}
		return AuthManager.instance;
	}

	/**
	 * Set the API client reference
	 */
	public setApiClient(apiClient: any): void {
		this.apiClient = apiClient;
	}

	/**
	 * Check if we have valid authentication
	 */
	public isAuthenticated(): boolean {
		const tokenData = this.currentTokenData();
		if (!tokenData) {
			return false;
		}

		// Check if token is still valid (with some buffer time)
		const now = new Date();
		const expiryWithBuffer = new Date(tokenData.expiresAt.getTime() - 10000);

		return now < expiryWithBuffer;
	}

	/**
	 * Get the current access token
	 */
	public getAccessToken(): string | null {
		if (!this.isAuthenticated()) {
			return null;
		}
		return this.currentTokenData()?.accessToken || null;
	}

	/**
	 * Get the current refresh token
	 */
	public getRefreshToken(): string | null {
		return this.currentTokenData()?.refreshToken || null;
	}

	/**
	 * Get the current user ID
	 */
	public getUserId(): string | null {
		return this.currentTokenData()?.userId || null;
	}

	/**
	 * Get the current organization ID
	 */
	public getOrganizationId(): string | null {
		return this.currentTokenData()?.organizationId || null;
	}

	/**
	 * Get the current tenant ID
	 */
	public getTenantId(): string | null {
		return this.currentTokenData()?.tenantId || null;
	}

	/**
	 * Get default parameters for API calls (tenant ID and organization ID)
	 */
	public getDefaultParams(): { tenantId?: string; organizationId?: string } {
		const params: { tenantId?: string; organizationId?: string } = {};

		const tenantId = this.getTenantId();
		const organizationId = this.getOrganizationId();

		if (tenantId) {
			params.tenantId = tenantId;
		}

		if (organizationId) {
			params.organizationId = organizationId;
		}

		return params;
	}

	/**
	 * Login with email and password
	 */
	public async login(email?: string, password?: string): Promise<boolean> {
		const authKey = getAuthKey();
		const state =
			authKey === undefined
				? this.processState
				: (this.keyedStates.get(authKey) ?? this.pendingStates.get(authKey) ?? createAuthState());

		// Prevent concurrent login attempts
		if (state.isLoginInProgress) {
			if (environment.debug) {
				logger.warn('🔑 Login already in progress, skipping duplicate attempt');
			}
			return false;
		}

		state.isLoginInProgress = true;
		if (authKey !== undefined && !this.keyedStates.has(authKey)) {
			this.pendingStates.set(authKey, state);
		}
		// Requests issued meanwhile wait for this login to end (see ensureValidTokenOnceSettled)
		let endLogin: () => void = () => undefined;
		state.pendingLogin = new Promise<void>((resolve) => {
			endLogin = resolve;
		});
		// The sign-in with the configured email and password: a failure is kept for the requests it leaves unsigned
		let isConfiguredPasswordLogin = false;

		try {
			const useConfigured = this.mayUseConfiguredLogin();
			// A login that names no credentials uses the configured ones, and GAUZY_API_TOKEN comes before the email
			// and password. The `login` tool always names its own.
			const namesNoCredentials = !email && !password;
			const hasApiToken = !!environment.auth.apiToken;
			if (namesNoCredentials && useConfigured && hasApiToken) {
				return await this.signInWithApiToken(state, authKey);
			}

			const credentials = {
				email: email || (useConfigured ? environment.auth.email : undefined),
				password: password || (useConfigured ? environment.auth.password : undefined)
			};

			if (!credentials.email || !credentials.password) {
				if (environment.debug) {
					logger.warn('🔑 No authentication credentials provided');
				}
				return false;
			}

			if (environment.debug) {
				logger.log(`🔑 Attempting login for: ${credentials.email}`);
			}

			isConfiguredPasswordLogin = namesNoCredentials && useConfigured;
			if (isConfiguredPasswordLogin) {
				this.configuredLoginError = null;
			}

			// Use the correct Gauzy API endpoint
			const response: IAuthResponse = await this.apiClient.post('/api/auth/login', credentials);

			if (response?.token && response?.refresh_token) {
				// Get current user's information including tenant and organization
				const { organizationId, tenantId } = await this.readUserScope(response.token);

				this.setTokenData(
					state,
					{
						accessToken: response.token,
						refreshToken: response.refresh_token,
						userId: response.user?.id,
						organizationId,
						tenantId,
						expiresAt: this.calculateTokenExpiry(response.token),
						source: email || password ? 'manual' : 'auto-login'
					},
					authKey
				);

				if (environment.debug) {
					logger.log(`✅ Login successful for user: ${response.user?.email || 'Unknown'}`);
					logger.log(`   User ID: ${response.user?.id || 'Not available'}`);
					logger.log(`   Tenant ID: ${tenantId || 'Not available'}`);
					logger.log(`   Organization ID: ${organizationId || 'Not available'}`);
				}

				return true;
			}

			if (environment.debug) {
				logger.warn('❌ Login failed - invalid response format');
			}
			if (isConfiguredPasswordLogin) {
				this.configuredLoginError = describeConfiguredLoginFailure(
					'the Gauzy API answered without an access token and a refresh token'
				);
			}
			return false;
		} catch (error) {
			if (environment.debug) {
				logger.error('❌ Login failed:', sanitizeForLogging(error));
			}
			if (isConfiguredPasswordLogin) {
				this.configuredLoginError = describeConfiguredLoginFailure(sanitizeErrorMessage(error));
			}
			return false;
		} finally {
			state.isLoginInProgress = false;
			state.pendingLogin = null;
			if (authKey !== undefined && this.pendingStates.get(authKey) === state) {
				this.pendingStates.delete(authKey);
			}
			endLogin();
		}
	}

	/**
	 * Sign in with GAUZY_API_TOKEN: exchange it for an access token, then read whose it is
	 */
	private async signInWithApiToken(state: IAuthState, authKey?: string): Promise<boolean> {
		if (environment.debug) {
			logger.log('Signing in with the API token');
		}

		const accessToken = await this.exchangeApiToken();
		if (!accessToken) {
			return false;
		}

		const { userId, organizationId, tenantId } = await this.readUserScope(accessToken);
		this.setTokenData(
			state,
			{
				accessToken,
				refreshToken: '',
				userId,
				organizationId,
				tenantId,
				expiresAt: this.calculateTokenExpiry(accessToken),
				// The account of whoever runs the server, shared with callers on this machine only, as an email and
				// password set for GAUZY_AUTO_LOGIN would be
				source: 'auto-login',
				fromApiToken: true
			},
			authKey
		);

		if (environment.debug) {
			logger.log('Signed in with the API token');
			logger.log(`   User ID: ${userId || 'Not available'}`);
			logger.log(`   Tenant ID: ${tenantId || 'Not available'}`);
			logger.log(`   Organization ID: ${organizationId || 'Not available'}`);
		}

		return true;
	}

	/**
	 * Exchange GAUZY_API_TOKEN for an access token. A token the API refused is not sent again.
	 *
	 * @returns The access token, or null; the reason is then kept for {@link getApiTokenError} and written to the log.
	 */
	private async exchangeApiToken(): Promise<string | null> {
		if (this.isApiTokenRefused) {
			return null;
		}

		try {
			const response: IApiTokenExchangeResponse = await this.apiClient.post(API_TOKEN_EXCHANGE_PATH, {
				token: environment.auth.apiToken
			});
			if (!response?.token) {
				this.recordApiTokenFailure({
					message: 'The Gauzy API answered the API token exchange without an access token.',
					isRefusal: false
				});
				return null;
			}
			this.apiTokenError = null;
			return response.token;
		} catch (error) {
			this.recordApiTokenFailure(describeApiTokenExchangeFailure(error));
			return null;
		}
	}

	/**
	 * Keep why the API token gave no access token. Written to the log whatever the debug setting: the person who set
	 * the token reads there that it needs replacing. The message never quotes the token.
	 */
	private recordApiTokenFailure(failure: IApiTokenExchangeFailure): void {
		this.apiTokenError = failure.message;
		if (failure.isRefusal) {
			this.isApiTokenRefused = true;
		}
		logger.error(failure.message);
	}

	/**
	 * Read the user a new access token belongs to, with its tenant and organization
	 */
	private async readUserScope(accessToken: string): Promise<IUserScope> {
		const scope: IUserScope = {};

		try {
			// Get current user data with employee relations to access organization info
			const userResponse = await this.apiClient.get('/api/user/me', {
				headers: { Authorization: `Bearer ${accessToken}` },
				params: {
					relations: ['employee', 'tenant'],
					includeEmployee: true
				}
			});

			if (userResponse) {
				scope.userId = userResponse.id;

				// Extract tenant ID directly from user data
				scope.tenantId = userResponse.tenantId || userResponse.tenant?.id;

				// Extract organization ID from employee data if available
				if (userResponse.employee) {
					scope.organizationId = userResponse.employee.organizationId;
				}

				// Fallback: try to get from user's organizations if employee not available
				if (!scope.organizationId && userResponse.organizations && userResponse.organizations.length > 0) {
					scope.organizationId = userResponse.organizations[0].id;
				}
			}
		} catch (error) {
			if (environment.debug) {
				logger.warn(
					'⚠️  Could not fetch user info for organization/tenant extraction:',
					sanitizeErrorMessage(error)
				);
			}
			// Don't use environment defaults anymore since we want to rely on actual user data
		}

		return scope;
	}

	/**
	 * Refresh the access token using the refresh token
	 */
	public async refreshToken(): Promise<boolean> {
		const state = this.resolveState() ?? createAuthState();

		// One refresh at a time: a caller that finds one in flight waits for it and takes what it gives. Two requests
		// the API refused with the same token both ask for a refresh; the second used to fail at once instead of being
		// sent again with the new token.
		if (state.isRefreshInProgress) {
			if (environment.debug) {
				logger.warn('🔄 Token refresh already in progress, waiting for it');
			}
			return state.pendingRefresh ? await state.pendingRefresh : false;
		}

		// Do not start a refresh while logout is revoking the current token pair
		if (state.isLogoutInProgress) {
			if (environment.debug) {
				logger.warn('🔄 Logout in progress, skipping token refresh');
			}
			return false;
		}

		state.isRefreshInProgress = true;
		state.pendingRefresh = this.performRefresh(state);

		try {
			return await state.pendingRefresh;
		} finally {
			state.isRefreshInProgress = false;
			state.pendingRefresh = null;
		}
	}

	/**
	 * Call the refresh endpoint and store the rotated token pair on the given login state
	 */
	private async performRefresh(state: IAuthState): Promise<boolean> {
		// A login from GAUZY_API_TOKEN has no refresh token: the API token is exchanged again
		if (state.tokenData?.fromApiToken) {
			return await this.exchangeApiTokenAgain(state);
		}

		try {
			if (!state.tokenData?.refreshToken) {
				if (environment.debug) {
					logger.warn('🔄 No refresh token available');
				}
				return false;
			}

			if (environment.debug) {
				logger.log('🔄 Refreshing access token...');
			}

			// Use the correct Gauzy API endpoint
			const response = await this.apiClient.post('/api/auth/refresh-token', {
				refresh_token: state.tokenData.refreshToken
			});

			if (response?.token && state.tokenData) {
				// Update the access token and expiry, and keep the rotated refresh token
				// since the API marks the previous one as rotated
				state.tokenData.accessToken = response.token;
				state.tokenData.expiresAt = this.calculateTokenExpiry(response.token);
				if (response.refresh_token) {
					state.tokenData.refreshToken = response.refresh_token;
				}

				if (environment.debug) {
					logger.log('✅ Token refreshed successfully');
				}

				return true;
			}

			if (environment.debug) {
				logger.warn('❌ Token refresh failed - invalid response');
			}
			return false;
		} catch (error) {
			if (environment.debug) {
				logger.error('❌ Token refresh failed:', sanitizeForLogging(error));
			}
			return false;
		}
	}

	/**
	 * Renew a login from GAUZY_API_TOKEN, once its access token expired or the API answered 401, by exchanging the
	 * token again. When the API refuses it, the login ends: it keeps no access token and is not renewed again.
	 */
	private async exchangeApiTokenAgain(state: IAuthState): Promise<boolean> {
		if (!this.mayUseConfiguredLogin()) {
			return false;
		}

		const renewing = state.tokenData;
		const accessToken = await this.exchangeApiToken();
		// A login that took this one's place during the exchange (the `login` tool, a logout) keeps its own tokens
		if (!renewing || state.tokenData !== renewing) {
			return false;
		}
		if (!accessToken) {
			if (this.isApiTokenRefused) {
				renewing.accessToken = '';
				renewing.expiresAt = new Date(0);
			}
			return false;
		}

		renewing.accessToken = accessToken;
		renewing.expiresAt = this.calculateTokenExpiry(accessToken);
		if (environment.debug) {
			logger.log('API token exchanged again');
		}
		return true;
	}

	/**
	 * Renew the current caller's token once the API refused it: start a refresh, or wait for the one in flight, for
	 * `timeoutMs` at most, as a request waits for a sign-in in flight (see {@link ensureValidTokenOnceSettled}).
	 *
	 * @returns Whether it gave a new token to send the refused request again with. When the wait ends first, the
	 * refresh goes on.
	 */
	public async renewRefusedToken(timeoutMs: number): Promise<boolean> {
		const renewal = this.refreshToken();
		return (await settlesWithin(renewal, timeoutMs)) && (await renewal);
	}

	/**
	 * Auto-login if enabled in environment
	 */
	public async autoLogin(): Promise<boolean> {
		if (!environment.auth.autoLogin) {
			return false;
		}

		if (this.isAuthenticated()) {
			if (environment.debug) {
				logger.log('✅ Already authenticated');
			}
			return true;
		}

		return await this.login();
	}

	/**
	 * Initialize authentication once on startup
	 */
	public async initialize(): Promise<boolean> {
		if (this.hasInitialized) {
			return this.isAuthenticated();
		}

		this.hasInitialized = true;

		if (environment.auth.autoLogin) {
			return await this.autoLogin();
		}

		return false;
	}

	/**
	 * Ensure we have a valid token, refresh if necessary
	 */
	public async ensureValidToken(): Promise<boolean> {
		// If we have a valid token, return true
		if (this.isAuthenticated()) {
			return true;
		}

		// If we have a refresh token, or an API token to exchange again, try to refresh
		const state = this.resolveState();
		if (state && this.isRenewable(state) && !state.isRefreshInProgress) {
			const refreshed = await this.refreshToken();
			if (refreshed) {
				return true;
			}
		}

		// Don't attempt auto-login in ensureValidToken to prevent loops
		// Auto-login should only happen during initialization
		return false;
	}

	/**
	 * Whether the current caller has a valid token for its next request, once the login or the refresh in flight for
	 * it has ended: the request then leaves with the token that gives. Without the wait, a request issued while the
	 * server was still signing in at start left unsigned and the API answered 401.
	 *
	 * The wait is bounded: a sign-in or a refresh that hangs holds a request for `timeoutMs` at most, the refresh the
	 * request starts itself included. A request that waited for a refresh takes what it gave: when it failed, the
	 * requests held for it do not each try it again in turn.
	 *
	 * @param timeoutMs How long to wait for what is in flight.
	 * @returns Whether it ended in that time, and whether the caller has a token to send. When it did not end, the
	 * token is the one the caller has now, if still valid, and what is in flight goes on.
	 */
	public async ensureValidTokenOnceSettled(timeoutMs: number): Promise<ISettledToken> {
		const deadline = Date.now() + timeoutMs;
		let hasWaitedForRefresh = false;

		for (;;) {
			const pending = this.pendingAuth();
			if (!pending) {
				if (hasWaitedForRefresh) {
					return { hasSettled: true, hasValidToken: this.isAuthenticated() };
				}
				// Nothing is in flight at this very moment, and ensureValidToken starts the refresh it needs before it
				// yields: a request issued in the same turn finds that refresh here and waits for it
				const tokenCheck = this.ensureValidToken();
				if (await settlesWithin(tokenCheck, deadline - Date.now())) {
					return { hasSettled: true, hasValidToken: await tokenCheck };
				}
				return { hasSettled: false, hasValidToken: this.isAuthenticated() };
			}

			const remaining = deadline - Date.now();
			if (remaining <= 0 || !(await settlesWithin(pending.settled, remaining))) {
				return { hasSettled: false, hasValidToken: this.isAuthenticated() };
			}
			hasWaitedForRefresh = hasWaitedForRefresh || pending.isRefresh;
		}
	}

	/**
	 * Waits for the sign-in in flight whose session the current caller acts with, if any. A tool reads the tenant and
	 * the organization of that session before it sends anything: called while the server was still signing in at
	 * start, it found none and answered that nobody was logged in.
	 *
	 * A token refresh is not waited for here: it leaves the tenant and the organization as they are, and the request
	 * the tool then makes waits for it (see {@link ensureValidTokenOnceSettled}).
	 *
	 * @param timeoutMs How long to wait at most. A sign-in that hangs goes on after that.
	 * @returns Whether no sign-in was in flight any more when the wait ended.
	 */
	public async whenSignInSettled(timeoutMs: number): Promise<boolean> {
		const deadline = Date.now() + timeoutMs;

		for (;;) {
			const pending = this.pendingAuth();
			if (!pending || pending.isRefresh) {
				return true;
			}

			const remaining = deadline - Date.now();
			if (remaining <= 0 || !(await settlesWithin(pending.settled, remaining))) {
				return false;
			}
		}
	}

	/**
	 * The login or the refresh in flight whose token the current caller's next request would carry, if any
	 */
	private pendingAuth(): IPendingAuth | null {
		const inFlight = (state: IAuthState | undefined): IPendingAuth | null => {
			if (state?.pendingLogin) {
				return { settled: state.pendingLogin, isRefresh: false };
			}
			if (state?.pendingRefresh) {
				return { settled: state.pendingRefresh, isRefresh: true };
			}
			return null;
		};

		const authKey = getAuthKey();
		if (authKey === undefined) {
			return inFlight(this.processState);
		}

		// A keyed caller's own login: a first one is kept apart until it gives a session
		const ownState = this.keyedStates.get(authKey);
		const ownPending = inFlight(ownState) ?? inFlight(this.pendingStates.get(authKey));
		if (ownPending || ownState) {
			return ownPending;
		}

		// With no login of its own, a caller on this machine acts as the GAUZY_AUTO_LOGIN account (see resolveState),
		// which may still be signing in. A caller from elsewhere never gets that account, and does not wait for it.
		return mayShareAutoLogin() ? inFlight(this.processState) : null;
	}

	/**
	 * Whether a login can get a new access token: with its refresh token, or by exchanging GAUZY_API_TOKEN again
	 * while the API has not refused it
	 */
	private isRenewable(state: IAuthState): boolean {
		if (state.tokenData?.refreshToken) {
			return true;
		}
		return !!state.tokenData?.fromApiToken && !this.isApiTokenRefused;
	}

	/**
	 * Whether the current caller acts with a login from GAUZY_API_TOKEN
	 */
	public isApiTokenLogin(): boolean {
		return !!this.currentTokenData()?.fromApiToken;
	}

	/**
	 * Logout and clear stored tokens
	 */
	public async logout(): Promise<void> {
		const authKey = getAuthKey();
		// A keyed caller only logs out its own login, never the shared auto-login account it may fall back to
		const ownState = authKey === undefined ? this.processState : this.keyedStates.get(authKey);
		if (ownState) {
			ownState.isLogoutInProgress = true;
		}

		try {
			// Wait for a running refresh so the rotated pair is the one revoked
			if (ownState?.pendingRefresh) {
				await ownState.pendingRefresh;
			}

			const ownTokenData = ownState?.tokenData;
			if (ownTokenData?.accessToken && this.apiClient) {
				const { accessToken, refreshToken } = ownTokenData;
				// Call logout endpoint to invalidate refresh token on server.
				// The header is set here because the request interceptor skips auth endpoints.
				await this.apiClient.post('/api/auth/logout', refreshToken ? { refresh_token: refreshToken } : {}, {
					headers: { Authorization: `Bearer ${accessToken}` }
				});
			}
		} catch (error) {
			// Ignore logout errors, we're clearing local data anyway
			if (environment.debug) {
				logger.warn('⚠️  Logout endpoint failed, clearing local data anyway');
			}
		} finally {
			this.clearTokenData(authKey);
			if (authKey === undefined) {
				this.hasInitialized = false; // Allow re-initialization after logout
				// Signed out on purpose: a later 401 is not explained by a sign-in that failed before
				this.configuredLoginError = null;
			}
			if (ownState) {
				ownState.isLogoutInProgress = false;
			}
			if (environment.debug) {
				logger.log('🔑 Logged out successfully');
			}
		}
	}

	/**
	 * Forget the login kept for an auth key (called when its session or connection goes away).
	 * When that key had a login of its own, `boundKeys` (connections still bound to it) get an empty one,
	 * so they fail as unauthenticated instead of silently running as the auto-login account.
	 */
	public clearKey(authKey: string, boundKeys: Iterable<string> = []): void {
		if (this.keyedStates.has(authKey)) {
			for (const boundKey of boundKeys) {
				if (!this.keyedStates.has(boundKey)) {
					this.keyedStates.set(boundKey, createAuthState());
				}
			}
		}
		this.keyedStates.delete(authKey);
		// A login still in flight for this key is dropped when it completes (see setTokenData)
		this.pendingStates.delete(authKey);
	}

	/** Whether this auth key (a session's id) holds a login of its own */
	public holdsLogin(authKey: string): boolean {
		return !!this.keyedStates.get(authKey)?.tokenData;
	}

	/**
	 * Whether the process-wide login is the account configured through GAUZY_AUTO_LOGIN,
	 * the only one that may be shared with callers that have not logged in themselves
	 */
	public isSharedAutoLoginIdentity(): boolean {
		return this.processState.tokenData?.source === 'auto-login';
	}

	/**
	 * Why GAUZY_API_TOKEN gives no access token, for a caller that signs in with it: stdio, or a caller on this machine
	 * whose login is the API token's or that has no login of its own. Null for every other caller (one that logged out
	 * of its own login keeps an empty one, and no longer acts with the API token), and while the token works.
	 */
	public getApiTokenError(): string | null {
		const tokenData = this.currentTokenData();
		const signsInWithApiToken = tokenData ? !!tokenData.fromApiToken : this.actsWithConfiguredLogin();
		if (!signsInWithApiToken || !this.mayUseConfiguredLogin()) {
			return null;
		}
		return this.apiTokenError;
	}

	/**
	 * Why the configured sign-in (GAUZY_API_TOKEN, or the GAUZY_AUTO_LOGIN email and password) gave no session, for a
	 * caller that acts with it: stdio, or a caller on this machine that never had a login of its own. Null for every
	 * other caller, and once the caller is signed in.
	 */
	public getSignInError(): string | null {
		const apiTokenError = this.getApiTokenError();
		if (apiTokenError) {
			return apiTokenError;
		}

		if (!this.actsWithConfiguredLogin() || this.currentTokenData()) {
			return null;
		}
		return this.configuredLoginError;
	}

	/**
	 * Whether the current caller acts with the configured sign-in: stdio, or a caller on this machine that never had a
	 * login of its own. One that logged out of its own login keeps an empty one, and acts with none.
	 */
	private actsWithConfiguredLogin(): boolean {
		const authKey = getAuthKey();
		return authKey === undefined || (!this.keyedStates.has(authKey) && mayShareAutoLogin());
	}

	/**
	 * Why the sign-in with the configured credentials, just tried for the current caller, gave it no session:
	 * `test_api_connection` signs in that way when the caller is not signed in, and said "authentication failed:
	 * undefined". A caller from elsewhere never gets that sign-in, nor its reason.
	 */
	public describeConfiguredSignInFailure(): string {
		if (!this.mayUseConfiguredLogin()) {
			return "a caller from another machine does not sign in with the server's own account: use the login tool";
		}
		// GAUZY_API_TOKEN comes before the email and password, so only one of the two reasons is ever kept
		const reason = this.apiTokenError ?? this.configuredLoginError;
		if (reason) {
			return reason;
		}
		const { apiToken, email, password } = environment.auth;
		if (!apiToken && !(email && password)) {
			return 'no sign-in is configured: set GAUZY_API_TOKEN, or GAUZY_AUTH_EMAIL and GAUZY_AUTH_PASSWORD';
		}
		return 'the sign-in with the configured credentials gave no session';
	}

	/**
	 * Give an auth key a copy of the current caller's login (used when a session is created from it)
	 */
	public copyLoginToKey(authKey: string): void {
		const tokenData = this.currentTokenData();
		if (tokenData) {
			this.keyedStates.set(authKey, { ...createAuthState(), tokenData: { ...tokenData } });
		}
	}

	/**
	 * Login state of the current caller. Without an auth key this is the process-wide login, as before.
	 * A keyed caller with no login of its own falls back to the process-wide login only when it is the auto-login account,
	 * and only when the transport found the caller on this machine (see `isLocalCaller`): anyone else who reaches the
	 * port would otherwise act as that account without credentials.
	 */
	private resolveState(): IAuthState | null {
		const authKey = getAuthKey();
		if (authKey === undefined) {
			return this.processState;
		}
		return (
			this.keyedStates.get(authKey) ??
			(this.isSharedAutoLoginIdentity() && mayShareAutoLogin() ? this.processState : null)
		);
	}

	private currentTokenData(): ITokenData | null {
		return this.resolveState()?.tokenData ?? null;
	}

	/**
	 * Whether the current caller may sign in with the configured credentials. They are the GAUZY_AUTO_LOGIN account of
	 * whoever runs the server. A keyed caller that may not share that account (one from another machine, see
	 * `isLocalCaller`) does not get it by logging in without credentials of its own either: `test_api_connection` logs
	 * in that way.
	 */
	private mayUseConfiguredLogin(): boolean {
		return getAuthKey() === undefined || mayShareAutoLogin();
	}

	/**
	 * Set token data
	 */
	private setTokenData(state: IAuthState, tokenData: ITokenData, authKey?: string): void {
		state.tokenData = tokenData;
		// Only keep it while the key still owns this state: a key cleared during the login must not get it back
		if (
			authKey !== undefined &&
			(this.keyedStates.get(authKey) === state || this.pendingStates.get(authKey) === state)
		) {
			this.keyedStates.set(authKey, state);
		}
	}

	/**
	 * Clear token data
	 */
	private clearTokenData(authKey?: string): void {
		if (authKey === undefined) {
			this.processState.tokenData = null;
		} else {
			// Keep an empty entry so the caller stays logged out instead of falling back to the auto-login account
			this.keyedStates.set(authKey, createAuthState());
		}
	}

	/**
	 * Calculate token expiry date from JWT token
	 */
	private calculateTokenExpiry(token: string): Date {
		try {
			// JWT tokens are base64 encoded, decode the payload
			const base64Url = token.split('.')[1];
			const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
			const jsonPayload = decodeURIComponent(
				atob(base64)
					.split('')
					.map((c) => `%${('00' + c.charCodeAt(0).toString(16)).slice(-2)}`)
					.join('')
			);
			const decoded = JSON.parse(jsonPayload);

			if (decoded.exp) {
				return new Date(decoded.exp * 1000); // Convert Unix timestamp to Date
			}
		} catch (error) {
			if (environment.debug) {
				logger.warn('⚠️  Could not decode JWT token expiry, using default');
			}
		}

		// Default to 1 hour from now if we can't decode
		return new Date(Date.now() + 3600000);
	}

	/**
	 * Get authentication status details
	 */
	public getAuthStatus() {
		const state = this.resolveState();
		return {
			isAuthenticated: this.isAuthenticated(),
			hasToken: !!state?.tokenData?.accessToken,
			hasRefreshToken: !!state?.tokenData?.refreshToken,
			userId: this.getUserId(),
			organizationId: this.getOrganizationId(),
			tenantId: this.getTenantId(),
			tokenExpiresAt: state?.tokenData?.expiresAt,
			autoLoginEnabled: environment.auth.autoLogin,
			hasInitialized: this.hasInitialized,
			isLoginInProgress: !!state?.isLoginInProgress,
			isRefreshInProgress: !!state?.isRefreshInProgress
		};
	}
}

// Export singleton instance
export const authManager = AuthManager.getInstance();
