import { Injectable } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import {
	IAuthResponse,
	ITermsAcceptanceClaim,
	ITermsAcceptanceDocument,
	IUser,
	IUserLoginInput,
	LanguagesEnum
} from '@gauzy/contracts';
import { distinctUntilChange, isNotEmpty } from '@gauzy/ui-core/common';
import { NbAuthResult, NbAuthStrategy, NbAuthStrategyClass } from '@nebular/auth';
import { CookieService } from 'ngx-cookie-service';
import { EMPTY, Observable, Subject, from, of, tap } from 'rxjs';
import { catchError, map, switchMap, take } from 'rxjs/operators';
import { deleteCookie } from '../../auth/cookie-helper';
import { Store } from '../store/store.service';
import { TimeTrackerService } from '../time-tracker/time-tracker.service';
import { TimesheetFilterService } from '../timesheet/timesheet-filter.service';
import { AuthService } from './auth.service';
import { isCheckoutSessionId } from './checkout-session';
import { ElectronService } from './electron.service';
import { readRegisterError } from './register-error';

@Injectable()
export class AuthStrategy extends NbAuthStrategy {
	private static config = {
		login: {
			redirect: {
				success: '/',
				failure: null
			},
			defaultErrors: ['Login/Email combination is not correct, please try again.'],
			defaultMessages: ['You have been successfully logged in.']
		},
		register: {
			redirect: {
				success: '/',
				failure: null
			},
			defaultErrors: ['Something went wrong, please try again.'],
			defaultMessages: ['You have been successfully registered.'],
			confirmEmailMessages: [
				'Your account has been created. Open the link in the email we sent you to activate it, then sign in.'
			]
		},
		logout: {
			redirect: {
				success: '/',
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
			defaultErrors: ['Something went wrong, please try again.'],
			defaultMessages: ['Reset password instructions have been sent to your email.']
		},
		resetPass: {
			redirect: {
				success: '/',
				failure: null
			},
			resetPasswordTokenKey: 'reset_password_token',
			defaultErrors: ['Password Reset Failed.'],
			defaultMessages: ['Your password has been successfully changed.']
		}
	};

	logout$: Subject<boolean> = new Subject();

	constructor(
		private readonly route: ActivatedRoute,
		private readonly authService: AuthService,
		private readonly store: Store,
		private readonly timeTrackerService: TimeTrackerService,
		private readonly timesheetFilterService: TimesheetFilterService,
		private readonly cookieService: CookieService,
		private readonly electronService: ElectronService
	) {
		super();
		this.logout$
			.pipe(
				distinctUntilChange(),
				tap(() => this._preLogout())
			)
			.subscribe();
	}

	static setup(options: { name: string }): [NbAuthStrategyClass, any] {
		return [AuthStrategy, options];
	}

	authenticate(data?: any): Observable<NbAuthResult> {
		const { email, password } = data;
		return this.login({
			email,
			password
		}).pipe(tap(() => this.rememberMe(data)));
	}

	/**
	 * Integrate client side remember me feature
	 */
	rememberMe(data?: any) {
		const rememberMe = !!data.rememberMe;
		if (rememberMe) {
			// Not sent cross-site, HTTPS-only when served over HTTPS, and kept for
			// 30 days instead of ending with the browser session.
			const options = {
				expires: 30,
				sameSite: 'Strict' as const,
				secure: typeof window !== 'undefined' && window.location?.protocol === 'https:'
			};
			this.cookieService.set('email', data.email?.trim(), options);
			this.cookieService.set('rememberMe', 'true', options);
		} else {
			this.cookieService.delete('rememberMe');
			this.cookieService.delete('email');
		}
	}

	/**
	 * Turn "the box is ticked" plus "this is what was displayed" into the claims
	 * the API records.
	 *
	 * Returns `null` when the box was not ticked or when the form never received
	 * the published documents — both are cases where there is nothing truthful to
	 * record, and submitting anyway is precisely the bug this replaces. Callers
	 * surface that as a validation failure rather than registering silently.
	 */
	private buildTermsClaims(
		accepted: boolean | undefined,
		documents: ITermsAcceptanceDocument[] | undefined
	): ITermsAcceptanceClaim[] | null {
		if (!accepted || !isNotEmpty(documents)) {
			return null;
		}

		return documents.map(({ documentId, version, sha256, locale }) => ({
			documentId,
			version,
			sha256,
			locale
		}));
	}

	/**
	 *
	 * @param data
	 * @returns
	 */
	register(data?: any): Observable<NbAuthResult> {
		const {
			email,
			fullName,
			password,
			confirmPassword,
			tenant,
			tags,
			terms,
			termsDocuments,
			stripeCheckoutSessionId,
			preferredLanguage = LanguagesEnum.ENGLISH
		} = data;
		if (password !== confirmPassword) {
			return of(new NbAuthResult(false, null, null, ["The passwords don't match."]));
		}

		// The register form gates its submit button on `terms`, and this
		// destructuring used to drop the value on the floor: the payload built
		// below never mentioned it, so the user saw a checkbox and the database
		// got nothing. `termsDocuments` carries the identity of the exact text
		// that was displayed next to it — document id, version and sha256, as
		// published by the server — so the acceptance can be recorded as
		// evidence rather than as an assertion.
		const termsClaims = this.buildTermsClaims(terms, termsDocuments);

		if (!termsClaims) {
			return of(
				new NbAuthResult(false, null, null, [
					'Please accept the Terms and Conditions and the Privacy Policy to continue.'
				])
			);
		}

		/**
		 *
		 */
		const register = {
			user: {
				firstName: fullName ? fullName.split(' ').slice(0, -1).join(' ') : null,
				lastName: fullName ? fullName.split(' ').slice(-1).join(' ') : null,
				email: email?.trim(),
				tenant,
				tags,
				preferredLanguage
			},
			password,
			confirmPassword,
			terms: termsClaims,
			// The buyer's completed Stripe Checkout Session, when they came from the shared checkout.
			// Only a well-formed id is sent; the API verifies it with Stripe.
			...(isCheckoutSessionId(stripeCheckoutSessionId) ? { stripeCheckoutSessionId } : {})
		};
		return this.authService.register(register).pipe(
			switchMap((res: IUser | any) => {
				if (res.status === 400) {
					throw new Error(res.message);
				}
				const user: IUser = res;
				// A self-registration stays inactive until the link in its verification email is opened: a
				// sign-in now would only be refused, so the person is asked to confirm their address first.
				if (isNotEmpty(user) && user.isActive === false) {
					return of(
						new NbAuthResult(true, res, false, [], AuthStrategy.config.register.confirmEmailMessages)
					);
				}
				if (isNotEmpty(user)) {
					return this.login({ email, password });
				} else {
					return EMPTY; // Ensure an observable is returned
				}
			}),
			catchError((err) => {
				// Show what the API told the person (e.g. "A subscription is required…") instead of the
				// generic default. The response stays on the result, so the register form can read
				// `checkoutUrl` from it and offer the way to the checkout.
				const { messages } = readRegisterError(err);
				return of(
					new NbAuthResult(false, err, false, messages ?? AuthStrategy.config.register.defaultErrors, [
						AuthStrategy.config.register.defaultErrors
					])
				);
			})
		);
	}

	logout(): Observable<NbAuthResult> {
		return from(this._logout());
	}

	/**
	 * Forgot password request strategy
	 *
	 * @param data
	 * @returns
	 */
	requestPassword(data?: any): Observable<NbAuthResult> {
		const { email } = data;
		return this.authService
			.requestPassword({
				email
			})
			.pipe(
				map((value: any) => {
					if (typeof value === 'boolean') {
						return new NbAuthResult(
							true,
							value,
							false,
							[],
							AuthStrategy.config.requestPass.defaultMessages
						);
					}
					return new NbAuthResult(
						false,
						value.response,
						false,
						value.message || AuthStrategy.config.requestPass.defaultErrors
					);
				}),
				catchError((error) => {
					return of(
						new NbAuthResult(false, error, false, AuthStrategy.config.requestPass.defaultErrors, [
							AuthStrategy.config.requestPass.defaultErrors
						])
					);
				})
			);
	}

	resetPassword(data?: any): Observable<NbAuthResult> {
		const { password, confirmPassword } = data;
		const token = this.route.snapshot.queryParamMap.get('token');

		if (password !== confirmPassword) {
			return of(new NbAuthResult(false, null, null, ['The password and confirmation password do not match.']));
		}

		return this.authService
			.resetPassword({
				token,
				password,
				confirmPassword
			})
			.pipe(
				map((res: any) => {
					if (res.status === 400) {
						throw new Error(res.message);
					}
					return new NbAuthResult(
						true,
						res,
						AuthStrategy.config.resetPass.redirect.success,
						[],
						AuthStrategy.config.resetPass.defaultMessages
					);
				}),
				catchError((err) => {
					return of(
						new NbAuthResult(false, err, false, AuthStrategy.config.resetPass.defaultErrors, [
							AuthStrategy.config.resetPass.defaultErrors
						])
					);
				})
			);
	}

	refreshToken(data?: any): Observable<NbAuthResult> {
		throw new Error('Not implemented yet');
	}

	private async _logout(): Promise<NbAuthResult> {
		const preferredLanguage = this.store.preferredLanguage;
		this.logout$.next(true);

		this.store.clear();
		this.store.serverConnection = 200;
		this.store.preferredLanguage = preferredLanguage;

		if (this.electronService.isElectron) {
			this.electronService.ipcRenderer.send('logout');
		}

		return new NbAuthResult(
			true,
			null,
			AuthStrategy.config.logout.redirect.success,
			[],
			AuthStrategy.config.logout.defaultMessages
		);
	}

	/**
	 * Performs pre-logout actions.
	 * Clears time tracking and timesheet filter, and logs out if the user is authenticated.
	 */
	private async _preLogout() {
		if (this.store.refresh_token) {
			this.authService
				.doLogout(this.store.refresh_token)
				.pipe(
					take(1),
					catchError(() => EMPTY)
				)
				.subscribe();
		}

		//remove time tracking/timesheet filter just before logout
		if (this.store.user && this.store.user.employee) {
			if (this.timeTrackerService.running) {
				if (!this.timeTrackerService.webTimerAllowed) {
					// The web timer is off: what runs may be another app's timer, so only this page's clock stops
					this.timeTrackerService.turnOffTimer();
				} else if (this.timeTrackerService.timerSynced?.isExternalSource) {
					this.timeTrackerService.remoteToggle();
				} else {
					await this.timeTrackerService.toggle();
				}
			}

			this.timeTrackerService.clearTimeTracker();
			this.timesheetFilterService.clear();
		}

		// Delete cookies
		deleteCookie('userId', { SameSite: 'None', Secure: true }); // Default path
		deleteCookie('token', { SameSite: 'None', Secure: true }); // Default path
		deleteCookie('refresh_token', { SameSite: 'None', Secure: true }); // Default path
	}

	public login(loginInput: IUserLoginInput): Observable<NbAuthResult> {
		loginInput.email = loginInput.email?.trim();
		return this.authService.login(loginInput).pipe(
			map((res: IAuthResponse) => {
				let user, token, refresh_token;
				if (res) {
					user = res.user;
					token = res.token;
					refresh_token = res.refresh_token;
				}

				if (!user) {
					return new NbAuthResult(false, res, false, AuthStrategy.config.login.defaultErrors);
				}

				// Reset selectedOrganization to prevent stale data from previous session.
				// OrganizationSelectorComponent will set the correct organization after login.
				this.store.selectedOrganization = user?.employee?.organization ?? null;

				this.store.userId = user.id;
				this.store.token = token;
				this.store.refresh_token = refresh_token;
				this.store.organizationId = user?.employee?.organizationId;
				this.store.tenantId = user?.tenantId;
				this.store.user = user;

				this.electronAuthentication({ user, token, refresh_token });

				return new NbAuthResult(
					true,
					res,
					this.route.snapshot.queryParams['returnUrl'] || AuthStrategy.config.login.redirect.success,
					[],
					AuthStrategy.config.login.defaultMessages
				);
			}),
			catchError((err) => {
				console.log(err);
				return of(
					new NbAuthResult(false, err, false, AuthStrategy.config.login.defaultErrors, [
						AuthStrategy.config.login.defaultErrors
					])
				);
			})
		);
	}

	public electronAuthentication({ user, token, refresh_token }: IAuthResponse) {
		try {
			if (this.electronService.isElectron) {
				this.electronService.ipcRenderer.send('auth_success', {
					user: user,
					token: token,
					refreshToken: refresh_token,
					userId: user.id,
					employeeId: user.employee ? user.employee.id : null,
					organizationId: user.employee ? user.employee.organizationId : null,
					tenantId: user.tenantId ? user.tenantId : null
				});
			}
		} catch (error) {
			console.log(error);
		}
	}
}
