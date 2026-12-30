import { Injectable, Optional } from '@angular/core';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService, AuthStrategy, DesktopTokenSyncService, ElectronService, Store } from '../services';
import { getCookie } from './cookie-helper';
import { LOGIN_URL, loginReturnUrl } from './login-return-url';

@Injectable()
export class AuthGuard {
	constructor(
		private readonly _router: Router,
		private readonly _authService: AuthService,
		private readonly _authStrategy: AuthStrategy,
		private readonly _store: Store,
		private readonly _electronService: ElectronService,
		@Optional() private readonly _desktopTokenSync?: DesktopTokenSyncService
	) {}

	/**
	 * Checks if the user is authenticated before allowing navigation to a route.
	 *
	 * @param {ActivatedRouteSnapshot} route - The route to navigate to.
	 * @param {RouterStateSnapshot} state - The current state of the router.
	 * @return {Promise<boolean>} A promise that resolves to true if the user is authenticated, false otherwise.
	 */
	async canActivate(route: ActivatedRouteSnapshot, state: RouterStateSnapshot): Promise<boolean> {
		const token = route.queryParamMap.get('token') || getCookie('token');
		const userId = route.queryParamMap.get('userId') || getCookie('userId');
		const refreshToken = route.queryParamMap.get('refresh_token') || getCookie('refresh_token');

		// If token and userId exist, store them
		if (token && userId) {
			this._store.token = token;
			this._store.userId = userId;
			this._store.refresh_token = refreshToken;
		}

		// Validate the token before proceeding
		if (token && !this.validateToken(token)) {
			console.error('Invalid token, redirecting to login page...');
			await this.handleLogout(state.url); // Handle invalid token
			return false; // Prevent navigation
		}

		// Check if the user is authenticated. A check that fails — the API unreachable, or a stale session whose
		// token refresh failed — answers "not authenticated" rather than rejecting: a rejected guard ends the
		// navigation in an error, nothing is rendered, and the app's loading skeleton never goes away (Q8d).
		if (await this._authService.isAuthenticated().catch(() => false)) {
			return true; // Allow navigation
		}

		// The Gauzy window of the desktop app may hold a pair the timer window has replaced since, or one that expired
		// while the app was closed: signing out here signs the timer out too, so it first takes over the newer pair, or
		// refreshes its own in its turn, and checks once more. Never in a browser.
		if (await this.recoverDesktopSession()) {
			if (await this._authService.isAuthenticated().catch(() => false)) {
				return true;
			}
		}

		// Not authenticated, handle logout
		await this.handleLogout(state.url);
		return false;
	}

	/**
	 * Refreshes the pair this window holds in its turn (see `DesktopTokenSyncService`). The main process decides there
	 * whether this window takes over the newer pair another window got (when its access token is still good) or
	 * refreshes, with that newer refresh token when there is one: taking a newer pair over without that check could
	 * install an access token that expired too.
	 *
	 * @returns Whether this window holds another pair now; false in a browser, and when the refresh is refused.
	 */
	private async recoverDesktopSession(): Promise<boolean> {
		const sync = this._desktopTokenSync;
		if (!sync?.isEnabled) {
			return false;
		}
		try {
			return await sync.refreshStoredTokens((refreshToken) => this._authService.refreshToken(refreshToken));
		} catch {
			return false;
		}
	}

	/**
	 * Handles the logout process and redirects to the login page.
	 *
	 * @param {string} returnUrl - The URL to return to after logging in.
	 */
	private async handleLogout(returnUrl: string): Promise<void> {
		if (this._electronService.isElectron) {
			try {
				this._electronService.ipcRenderer.send('logout');
			} catch (error) {
				console.error('Error sending logout message to Electron:', error);
			}
		}

		try {
			await firstValueFrom(this._authStrategy.logout());
		} catch (error) {
			// The session is being left either way; a failed clean-up must not keep the user off the sign-in page.
			console.error('Error while logging out:', error);
		}

		// Never an authentication page as the place to come back to: that is how the sign-in URL nested (Q8d).
		const target = loginReturnUrl(returnUrl);

		await this._router.navigate([LOGIN_URL], target ? { queryParams: { returnUrl: target } } : {});
	}

	/**
	 * Validates the format of a JWT token.
	 *
	 * @param {string} token - The JWT token to validate.
	 * @returns {boolean} - Returns true if the token is valid, otherwise false.
	 */
	private validateToken(token: string): boolean {
		return typeof token === 'string' && token.trim().length > 0 && token.split('.').length === 3;
	}
}
