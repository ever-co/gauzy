import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import {
	IAuthResponse,
	ISigninCodeRequestInput,
	IUser,
	IUserCodeInput,
	IUserEmailInput,
	IUserLoginInput,
	IUserRegistrationInput,
	IUserSigninWorkspaceResponse,
	IUserTokenInput,
	ITermsAcceptanceClaim,
	ITermsAcceptanceDocument,
	ITermsNoticeDates,
	ITermsNoticeSeenInput,
	ITermsPendingDocument,
	PermissionsEnum,
	RolesEnum
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { Observable, firstValueFrom } from 'rxjs';

@Injectable()
export class AuthService {
	constructor(private readonly http: HttpClient) {}

	isAuthenticated(): Promise<boolean> {
		return firstValueFrom(this.http.get<boolean>(`${API_PREFIX}/auth/authenticated`));
	}

	confirmEmail(body: IUserEmailInput & IUserTokenInput): Observable<Object> {
		return this.http.post<Object>(`${API_PREFIX}/auth/email/verify`, body);
	}

	/**
	 * Whether the signed-in user still has to verify their email, and whether a still-valid
	 * verification email has actually been sent to them. Answers 404 when the deployment has email
	 * verification switched off. `verificationEmailSent` is absent on older APIs.
	 */
	getEmailVerificationStatus(): Observable<{ isEmailVerified: boolean; verificationEmailSent?: boolean }> {
		return this.http.get<{ isEmailVerified: boolean; verificationEmailSent?: boolean }>(
			`${API_PREFIX}/auth/email/verify/status`
		);
	}

	/**
	 * Email the signed-in user a new verification link (rate limited by the API). Sends no
	 * overrides, so the link opens this app's own confirm-email page.
	 */
	resendEmailVerificationLink(): Observable<Object> {
		return this.http.post<Object>(`${API_PREFIX}/auth/email/verify/resend-link`, {});
	}

	login(loginInput: IUserLoginInput): Observable<IAuthResponse> {
		return this.http.post<IAuthResponse>(`${API_PREFIX}/auth/login`, loginInput);
	}

	/**
	 * Sign in to workspaces with the provided input.
	 *
	 * @param input - The input containing user login information.
	 * @returns An observable of the response for signing in to workspaces.
	 */
	findWorkspaces(input: IUserLoginInput): Observable<IUserSigninWorkspaceResponse> {
		try {
			// Send a POST request to the server endpoint with the provided input
			return this.http.post<IUserSigninWorkspaceResponse>(`${API_PREFIX}/auth/signin.email.password`, input);
		} catch (error) {
			console.log('Error while signing in workspaces: %s', error?.message);
			// Handle errors appropriately (e.g., log, throw, etc.)
			throw error;
		}
	}

	/**
	 *
	 */
	sendSigninCode(input: ISigninCodeRequestInput) {
		try {
			// Send a POST request to the server endpoint with the provided input
			return this.http.post<IUserEmailInput>(`${API_PREFIX}/auth/signin.email`, input);
		} catch (error) {
			console.log('Error while sending magic code: %s', error?.message);
			// Handle errors appropriately (e.g., log, throw, etc.)
			throw error;
		}
	}

	/**
	 *
	 */
	confirmSignInByCode(input: IUserEmailInput & IUserCodeInput) {
		try {
			// Send a POST request to the server endpoint with the provided input
			return this.http.post<IUserSigninWorkspaceResponse>(`${API_PREFIX}/auth/signin.email/confirm`, input);
		} catch (error) {
			console.log('Error while confirm signin by email & magic code: %s', error?.message);
			// Handle errors appropriately (e.g., log, throw, etc.)
			throw error;
		}
	}

	/**
	 * Sign in to a specific tenant workspace using the provided input.
	 *
	 * @param input - The input containing user email and token.
	 * @returns An observable of the response for signing in to the specific tenant workspace.
	 */
	signinWorkspaceByToken(input: IUserEmailInput & IUserTokenInput) {
		try {
			// Send a POST request to the server endpoint with the provided input
			return this.http.post<IAuthResponse>(`${API_PREFIX}/auth/signin.workspace`, input);
		} catch (error) {
			console.log('Error while signing in specific tenant workspace: %s', error?.message);
			// Handle errors appropriately (e.g., log, throw, etc.)
			throw error;
		}
	}

	/**
	 * Logout API Route
	 *
	 * @returns
	 */
	doLogout(refreshToken: string): Observable<boolean> {
		return this.http.post<boolean>(`${API_PREFIX}/auth/logout`, { refresh_token: refreshToken });
	}

	register(input: IUserRegistrationInput): Observable<IUser> {
		return this.http.post<IUser>(`${API_PREFIX}/auth/register`, input);
	}

	/**
	 * The legal documents a new account must accept, as currently published.
	 *
	 * Fetched rather than hard-coded so the version and the sha256 the user is
	 * shown are the ones the server will accept — and so the object that gates
	 * the submit button is the same object that gets posted back. Hard-coding a
	 * version in the client is how a checkbox ends up meaning nothing.
	 */
	getRequiredTermsDocuments(locale?: string): Observable<ITermsAcceptanceDocument[]> {
		return this.http.get<ITermsAcceptanceDocument[]>(`${API_PREFIX}/terms/required`, {
			params: toParams(locale ? { locale } : {})
		});
	}

	/**
	 * The required legal documents the signed-in user has not accepted in their current version. Empty on
	 * an installation that does not show the notice about updated Terms, which is the default.
	 */
	getPendingTermsDocuments(locale?: string): Observable<ITermsPendingDocument[]> {
		return this.http.get<ITermsPendingDocument[]>(`${API_PREFIX}/terms/pending`, {
			params: toParams(locale ? { locale } : {})
		});
	}

	/**
	 * Record that the notice about this document was shown to the signed-in user. The API keeps the first time,
	 * and answers it with the day from which the document applies to them.
	 */
	markTermsNoticeSeen(notice: ITermsNoticeSeenInput): Observable<ITermsNoticeDates> {
		return this.http.post<ITermsNoticeDates>(`${API_PREFIX}/terms/seen`, notice);
	}

	/** Record that the signed-in user accepts these documents, named exactly as the server published them. */
	acceptTerms(terms: ITermsAcceptanceClaim[]): Observable<unknown> {
		return this.http.post(`${API_PREFIX}/terms/accept`, { terms });
	}

	requestPassword(requestPasswordInput): Observable<{ id?: string; token?: string }> {
		return this.http.post<IAuthResponse>(`${API_PREFIX}/auth/request-password`, requestPasswordInput);
	}

	resetPassword(resetPasswordInput) {
		return this.http.post(`${API_PREFIX}/auth/reset-password`, resetPasswordInput);
	}

	/**
	 * Checks if the current user has the specified roles.
	 *
	 * @param {RolesEnum[]} roles - An array of roles to check.
	 * @return {Observable<boolean>} An observable that emits a boolean indicating whether the user has the specified roles.
	 */
	hasRole(roles: RolesEnum[]): Observable<boolean> {
		return this.http.get<boolean>(`${API_PREFIX}/auth/role`, {
			params: toParams({ roles })
		});
	}

	/**
	 * Checks if the user has the specified permissions.
	 *
	 * @param {...PermissionsEnum[]} permissions - The permissions to check.
	 * @return {Observable<boolean>} An observable that emits a boolean indicating whether the user has the specified permissions.
	 */
	hasPermissions(...permissions: PermissionsEnum[]): Observable<boolean> {
		return this.http.get<boolean>(`${API_PREFIX}/auth/permissions`, {
			params: toParams({ permissions })
		});
	}

	/**
	 * GET access token from refresh token
	 *
	 * @param refresh_token
	 * @returns
	 */
	refreshToken(refresh_token: string): Promise<{ token: string; refresh_token: string } | null> {
		return firstValueFrom(this.http.post<any>(`${API_PREFIX}/auth/refresh-token`, { refresh_token }));
	}

	/**
	 * Get all workspaces (tenants) that the current authenticated user has access to.
	 *
	 * @param includeTeams - Whether to include teams in the response (default: false).
	 * @returns An observable of the user signin workspace response.
	 */
	getUserWorkspaces(includeTeams = false): Observable<IUserSigninWorkspaceResponse> {
		return this.http.get<IUserSigninWorkspaceResponse>(`${API_PREFIX}/auth/workspaces`, {
			params: toParams({ includeTeams })
		});
	}

	/**
	 * Switch the current user to a different workspace (tenant).
	 *
	 * @param tenantId - The ID of the tenant to switch to.
	 * @returns An observable of the authentication response with new tokens or null if switching fails.
	 */
	switchWorkspace(tenantId: string): Observable<IAuthResponse | null> {
		return this.http.post<IAuthResponse | null>(`${API_PREFIX}/auth/switch-workspace`, { tenantId });
	}

	/**
	 * Switch the current user to a different organization within the same workspace.
	 *
	 * @param organizationId - The ID of the organization to switch to.
	 * @returns An observable of the authentication response with new tokens or null if switching fails.
	 */
	switchOrganization(organizationId: string): Observable<IAuthResponse | null> {
		return this.http.post<IAuthResponse | null>(`${API_PREFIX}/auth/switch-organization`, { organizationId });
	}
}
