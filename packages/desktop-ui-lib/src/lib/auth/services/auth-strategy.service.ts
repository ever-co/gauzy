import { Injectable } from '@angular/core';
import { DesktopAuthTokenChannel, IAuthResponse, IUser } from '@gauzy/contracts';
import {
	IDesktopTokenIpc,
	IRefreshedTokens,
	newerDesktopTokens,
	refreshTokensThroughDesktop
} from '@gauzy/ui-core/common';
import { NbAuthResult, NbAuthStrategy, NbAuthStrategyClass } from '@nebular/auth';
import { BehaviorSubject, EMPTY, Observable, defer, firstValueFrom, from, of, switchMap, take } from 'rxjs';
import { catchError, filter, finalize, map, tap } from 'rxjs/operators';
import { ElectronService } from '../../electron/services';
import { Store, TimeTrackerDateManager } from '../../services';
import { AuthService } from './auth.service';

/**
 * The claims of a JWT. Its parts are base64url, which `atob` refuses as soon as they hold a `-` or `_` (a claim such as
 * the user agent can bring them in): they are made base64 first.
 *
 * @throws When `token` is not a JWT.
 */
function decodeJwtPayload(token: string): any {
	const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
	return JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '=')));
}

@Injectable()
export class AuthStrategy extends NbAuthStrategy {
	private static config = {
		login: {
			redirect: {
				success: '/time-tracker',
				failure: null
			},
			defaultErrors: ['Login/Email combination is not correct, please try again.'],
			defaultMessages: ['You have been successfully logged in.'],
			roleErrors: ['Your account is not an employee']
		},
		register: {
			redirect: {
				success: '/time-tracker',
				failure: null
			},
			defaultErrors: ['Something went wrong, please try again.'],
			defaultMessages: ['You have been successfully registered.']
		},
		logout: {
			redirect: {
				success: '/auth/login',
				failure: null
			},
			defaultErrors: ['Something went wrong, please try again.'],
			defaultMessages: ['You have been successfully logged out.']
		},
		requestPass: {
			redirect: {
				success: '/',
				failure: null
			},
			defaultErrors: ['Email is not correct, please try again.'],
			defaultMessages: ['Reset password instructions have been sent to your email.']
		},
		resetPass: {
			redirect: {
				success: '/',
				failure: null
			},
			resetPasswordTokenKey: 'reset_password_token',
			defaultErrors: ['Something went wrong, please try again.'],
			defaultMessages: ['Your password has been successfully changed.']
		}
	};

	/**
	 * Bumped by every `storeAuthenticationData()` (a sign-in, an organization switch): a token refresh that began
	 * before must neither store its answer then (it would pair the tokens of the organization left with the user,
	 * employee and Electron account of the one entered) nor report its failure as the end of the session.
	 */
	private _credentialsGeneration = 0;

	/** Token refreshes under way (proactive, or after a 401). */
	private readonly _refreshesInFlight$ = new BehaviorSubject<number>(0);

	/** Held while `replaceCredentials()` runs; a token refresh asked for meanwhile waits for it. */
	private readonly _replacingCredentials$ = new BehaviorSubject<boolean>(false);

	constructor(
		private readonly authService: AuthService,
		private readonly store: Store,
		private readonly electronService: ElectronService
	) {
		super();
		this.listenForDesktopTokens();
	}

	/**
	 * Run `operation`, which replaces the credentials (an organization switch: the API call, then storing the tokens it
	 * issued), with no token refresh overlapping it. It starts once the refreshes under way have landed, so the switch
	 * request carries the newest access token and no refresh answer for the organization left arrives afterwards;
	 * refreshes asked for meanwhile start once it is over, with the refresh token it left.
	 *
	 * `operation` must not wait for a token refresh itself (its requests skip it, see `SKIP_TOKEN_REFRESH`).
	 */
	public async replaceCredentials<T>(operation: () => Promise<T>): Promise<T> {
		// Taking the lock in the same emission that saw no refresh under way leaves no gap for one to start.
		await firstValueFrom(
			this._refreshesInFlight$.pipe(
				filter((count) => count === 0),
				take(1),
				tap(() => this._replacingCredentials$.next(true))
			)
		);
		try {
			return await operation();
		} finally {
			this._replacingCredentials$.next(false);
		}
	}

	static setup(options: { name: string }): [NbAuthStrategyClass, any] {
		return [AuthStrategy, options];
	}

	authenticate(args: { email: string; password: string; rememberMe?: boolean | null }): Observable<NbAuthResult> {
		const { email, password } = args;
		// TODO implement remember me feature
		// const rememberMe = !!args.rememberMe;
		return this.login({
			email,
			password
		});
	}

	register(data?: any): Observable<NbAuthResult> {
		return of(
			new NbAuthResult(false, {}, false, AuthStrategy.config.register.defaultErrors, [
				AuthStrategy.config.register.defaultErrors
			])
		);
	}

	resetPassword(data?: any): Observable<NbAuthResult> {
		return of(
			new NbAuthResult(false, {}, false, AuthStrategy.config.register.defaultErrors, [
				AuthStrategy.config.register.defaultErrors
			])
		);
	}

	requestPassword(args: { email: string }): Observable<NbAuthResult> {
		const { email } = args;
		return this.authService
			.requestPassword({
				email
			})
			.pipe(
				map((res: { token: string }) => {
					let token;
					if (res) {
						token = res.token;
					}
					if (!token) {
						return new NbAuthResult(false, res, false, AuthStrategy.config.requestPass.defaultErrors);
					}
					return new NbAuthResult(true, res, false, [], AuthStrategy.config.requestPass.defaultMessages);
				}),
				catchError((err) => {
					console.log(err);
					return of(
						new NbAuthResult(false, err, false, AuthStrategy.config.requestPass.defaultErrors, [
							AuthStrategy.config.requestPass.defaultErrors
						])
					);
				})
			);
	}

	refreshToken(): Observable<NbAuthResult> {
		// Wait while an organization switch replaces the credentials, then refresh with the refresh token it left.
		return this._replacingCredentials$.pipe(
			filter((replacing) => !replacing),
			take(1),
			switchMap(() => defer(() => this.refreshStoredToken()))
		);
	}

	private refreshStoredToken(): Observable<NbAuthResult> {
		const refreshToken = this.store.refreshToken;

		if (!refreshToken) {
			return of(
				new NbAuthResult(false, null, false, ['No refresh token available'], ['No refresh token available'])
			);
		}

		const generation = this._credentialsGeneration;
		this._refreshesInFlight$.next(this._refreshesInFlight$.getValue() + 1);

		return this.requestTokenRefresh(refreshToken).pipe(
			map((res: { token: string; refresh_token: string }) => {
				if (generation !== this._credentialsGeneration) {
					// The credentials were replaced meanwhile: theirs stay.
					return this.supersededRefreshResult();
				}

				if (!res || !res.token || !res.refresh_token) {
					return new NbAuthResult(false, res, false, ['Failed to refresh token']);
				}

				// Validate the new tokens before storing
				if (!this.isValidToken(res.token)) {
					console.error('Received invalid access token from refresh');
					return new NbAuthResult(false, res, false, ['Invalid access token received']);
				}

				// Update access token and refresh token in store
				this.store.token = res.token;
				this.store.refreshToken = res.refresh_token;

				// Set token expiry (extract exp claim from JWT or use default 1 hour)
				this.setTokenExpiry(res.token);

				return new NbAuthResult(true, res, false, [], ['Token refreshed successfully']);
			}),
			catchError((error) => {
				if (generation !== this._credentialsGeneration) {
					// Refused for the credentials replaced meanwhile (an organization switch replaces the refresh
					// token held before): the session goes on with the new ones.
					return of(this.supersededRefreshResult());
				}
				console.error('Token refresh failed:', error);
				return of(new NbAuthResult(false, error, false, ['Token refresh failed'], ['Token refresh failed']));
			}),
			finalize(() => this._refreshesInFlight$.next(this._refreshesInFlight$.getValue() - 1))
		);
	}

	/**
	 * `POST /auth/refresh-token`, in this window's turn when it is a window of the desktop app.
	 *
	 * The timer window holds the same refresh token as the Gauzy window (it hands its sign-in over), and the API replaces
	 * a refresh token each time it is used: so the windows refresh one at a time through the main process, and a window
	 * takes over the pair another one got instead of refreshing with the refresh token that pair replaced (see
	 * `refreshTokensThroughDesktop`). The answer is stored as a refresh answer.
	 */
	private requestTokenRefresh(refreshToken: string): Observable<IRefreshedTokens> {
		const ipc = this.desktopIpc;
		if (!ipc) {
			return this.authService.refreshToken(refreshToken);
		}
		return defer(() =>
			refreshTokensThroughDesktop(ipc, refreshToken, (token) => firstValueFrom(this.authService.refreshToken(token)))
		);
	}

	/**
	 * Takes over the newer pair of this session another window of the desktop app got from a refresh, when the main
	 * process has one.
	 *
	 * @returns Whether this window holds another pair now.
	 */
	public async adoptNewerDesktopTokens(): Promise<boolean> {
		const ipc = this.desktopIpc;
		const held = this.store.refreshToken;
		if (!ipc || !held) {
			return false;
		}
		const tokens = await newerDesktopTokens(ipc, held);
		// A pair stored meanwhile (a sign-in, an organization switch) is not replaced
		if (!tokens || this.store.refreshToken !== held || !this.isValidToken(tokens.token)) {
			return false;
		}
		this.store.token = tokens.token;
		this.store.refreshToken = tokens.refreshToken;
		this.setTokenExpiry(tokens.token);
		return true;
	}

	/** Takes over the pair another window got as soon as the main process says it changed. */
	private listenForDesktopTokens(): void {
		const ipc = this.desktopIpc as (IDesktopTokenIpc & { on?: (channel: string, listener: () => void) => void }) | null;
		if (!ipc?.on) {
			return;
		}
		try {
			ipc.on(DesktopAuthTokenChannel.CHANGED, () => void this.adoptNewerDesktopTokens());
		} catch {
			// A window whose preload does not pass the channel keeps refreshing on its own
		}
	}

	/**
	 * The `ipcRenderer` of a window of the Gauzy desktop apps (whose main process keeps the windows' pairs the same);
	 * null elsewhere, and in the agent (a context-bridge window with one window to sign in).
	 */
	private get desktopIpc(): IDesktopTokenIpc | null {
		const electron = this.electronService;
		return electron?.isElectron ? (electron.ipcRenderer ?? null) : null;
	}

	/**
	 * The answer to a refresh that the credentials stored meanwhile have overtaken: nothing is stored, and the caller
	 * goes on with the token in the store (a retried request carries it).
	 */
	private supersededRefreshResult(): NbAuthResult {
		console.warn('[AuthStrategy] Credentials replaced while refreshing the token; keeping the new ones');
		return new NbAuthResult(true, null, false, [], ['Credentials replaced while refreshing']);
	}

	logout(isRestart?: boolean): Observable<NbAuthResult> {
		this.authService
			.doLogout(this.store.refreshToken)
			.pipe(
				take(1),
				catchError(() => EMPTY)
			)
			.subscribe();
		return from(this._logout(isRestart));
	}

	private async _logout(isRestart?: boolean): Promise<NbAuthResult> {
		this.store.clear();
		this.store.serverConnection = 200;
		if (this.electronService.isElectron) {
			try {
				await this.electronService.ipcRenderer.invoke('FINAL_LOGOUT', { isRestart });
			} catch (error) {}
		}

		return new NbAuthResult(
			true,
			null,
			AuthStrategy.config.logout.redirect.success,
			[],
			AuthStrategy.config.logout.defaultMessages
		);
	}

	public login(loginInput): Observable<NbAuthResult> {
		return this.authService.login(loginInput).pipe(
			switchMap((res: IAuthResponse) => {
				const user = res?.user;

				if (!user) {
					return of(new NbAuthResult(false, res, false, AuthStrategy.config.login.defaultErrors));
				}

				if (!user.employee) {
					return of(new NbAuthResult(false, res, false, AuthStrategy.config.login.roleErrors));
				}

				// Store authentication data using centralized method
				this.storeAuthenticationData(res);

				// Send authentication data to Electron main process if in Electron environment
				return this.authService
					.electronAuthentication(res)
					.pipe(
						switchMap(() =>
							of(
								new NbAuthResult(
									true,
									res,
									AuthStrategy.config.login.redirect.success,
									[],
									AuthStrategy.config.login.defaultMessages
								)
							)
						)
					);
			}),
			catchError((err) => {
				const isLoginOffline = !!this.store?.user && !!this.store?.token;

				if (isLoginOffline) {
					try {
						// Validate user has employee record even in offline mode
						this.validateEmployeeUser(this.store.user);
					} catch (error) {
						console.error('[AuthStrategy] Offline login failed:', error.message);
						return of(
							new NbAuthResult(false, err, false, AuthStrategy.config.login.roleErrors, [
								AuthStrategy.config.login.roleErrors
							])
						);
					}

					const res: IAuthResponse = {
						user: this.store.user,
						token: this.store.token,
						refresh_token: this.store.refreshToken
					};

					return this.authService
						.electronAuthentication(res)
						.pipe(
							switchMap(() =>
								of(
									new NbAuthResult(
										true,
										res,
										AuthStrategy.config.login.redirect.success,
										[],
										AuthStrategy.config.login.defaultMessages
									)
								)
							)
						);
				}

				return of(
					new NbAuthResult(false, err, false, AuthStrategy.config.login.defaultErrors, [
						AuthStrategy.config.login.defaultErrors
					])
				);
			})
		);
	}

	/**
	 * Extracts expiry time from JWT token, or sets a default expiry (1 hour) when it has none that can be read.
	 * Public method to be reused across login components
	 * @param token JWT token
	 */
	public setTokenExpiry(token: string): void {
		try {
			// Decode JWT to get expiry claim
			const payload = decodeJwtPayload(token);
			if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
				// exp is in seconds, convert to milliseconds. An expiry already passed is kept as well (a token handed
				// over late): the token is then refreshed at the next check, where a default would put that off an hour.
				this.store.tokenExpiresAt = payload.exp * 1000;
				return;
			} else {
				console.warn('Token has no exp claim, using default 1 hour');
			}
		} catch (error) {
			console.warn('Failed to parse token expiry, using default 1 hour:', error);
		}

		// Default to 1 hour if parsing failed or expiry is invalid
		this.store.tokenExpiresAt = Date.now() + 60 * 60 * 1000;
	}

	/**
	 * Validates that a user has an employee record (required for desktop app)
	 * Public method to be reused across login components
	 * @param user User object to validate
	 * @throws Error if user has no employee record
	 */
	public validateEmployeeUser(user: IUser): void {
		if (!user.employee) {
			throw new Error('User must be an employee to access this application');
		}
	}

	/**
	 * Stores authentication data in the store
	 * Centralizes the token storage logic to ensure consistency
	 * @param authResponse Authentication response containing user, token, and refresh_token
	 */
	public storeAuthenticationData(authResponse: IAuthResponse & { refreshToken?: string }): void {
		const { user, token } = authResponse;
		// The API answers with `refresh_token`; the Gauzy window hands its sign-in to the timer (`gauzy_auth_success`)
		// as `refreshToken`. Reading only the first left the timer without a refresh token there, so the first expired
		// access token signed the user out instead of being refreshed.
		const refresh_token = authResponse.refresh_token ?? authResponse.refreshToken;

		// Validate user has employee record
		this.validateEmployeeUser(user);

		const { id, employee, tenantId } = user;

		// A token refresh under way began with the credentials replaced here.
		this._credentialsGeneration++;

		// Store organization data
		TimeTrackerDateManager.organization = employee.organization;
		this.store.organizationId = employee.organizationId;
		this.store.tenantId = tenantId;

		// Store user data
		this.store.userId = id;
		this.store.user = user;

		// Store tokens
		this.store.token = token;
		this.store.refreshToken = refresh_token;

		// Set token expiry
		this.setTokenExpiry(token);
	}

	/**
	 * Validates that a token is a properly formatted JWT with valid claims.
	 * @param token Token to validate
	 * @returns true if token appears valid
	 */
	private isValidToken(token: string): boolean {
		if (!token || typeof token !== 'string') {
			return false;
		}

		// JWT should have 3 parts separated by dots
		const parts = token.split('.');
		if (parts.length !== 3) {
			return false;
		}

		// Try to decode and validate the payload
		try {
			const payload = decodeJwtPayload(token);

			// Validate required JWT claims
			if (!payload.exp) {
				console.warn('[AuthStrategy] Token missing exp claim');
				return false;
			}

			// Check if token is expired (with small buffer for clock skew)
			const now = Math.floor(Date.now() / 1000);
			const clockSkewBuffer = 60; // 60 seconds buffer
			if (payload.exp < now - clockSkewBuffer) {
				console.warn('[AuthStrategy] Token is expired');
				return false;
			}

			// Validate token is not from the future (with buffer)
			if (payload.iat && payload.iat > now + clockSkewBuffer) {
				console.warn('[AuthStrategy] Token issued in the future');
				return false;
			}

			// Validate nbf (not before) claim if present
			if (payload.nbf && payload.nbf > now + clockSkewBuffer) {
				console.warn('[AuthStrategy] Token not yet valid (nbf)');
				return false;
			}

			return true;
		} catch (error) {
			console.error('[AuthStrategy] Token validation error:', error);
			return false;
		}
	}
}
