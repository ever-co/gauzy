import { inject, Injectable } from '@angular/core';
import { DesktopAuthTokenChannel } from '@gauzy/contracts';
import { IRefreshedTokens, newerDesktopTokens, refreshTokensThroughDesktop } from '@gauzy/ui-core/common';
import { Store } from '../store/store.service';
import { ElectronService } from './electron.service';

/**
 * Keeps the token pair of the Gauzy window of the desktop app the same as the timer window's.
 *
 * The Gauzy window hands its sign-in to the timer window, so both hold the same refresh token, and the API replaces a
 * refresh token each time it is used. This window therefore refreshes through the main process (one window at a time,
 * taking over a newer pair another window got instead of refreshing), and takes over the pair another window got from
 * a refresh as soon as the main process says so.
 *
 * In a browser `isEnabled` is false and nothing here runs: the web app refreshes exactly as before.
 */
@Injectable({ providedIn: 'root' })
export class DesktopTokenSyncService {
	private readonly store = inject(Store);
	private readonly electronService = inject(ElectronService, { optional: true });

	constructor() {
		if (this.isEnabled) {
			this.electronService.ipcRenderer.on(DesktopAuthTokenChannel.CHANGED, () => void this.adoptNewerTokens());
		}
	}

	/** Whether this is a window of the desktop app: false in a browser. */
	get isEnabled(): boolean {
		return !!this.electronService?.isElectron && !!this.electronService.ipcRenderer;
	}

	/**
	 * Refreshes the token pair in this window's turn, or takes over the newer pair another window got (see
	 * `refreshTokensThroughDesktop`). The caller stores the answer as it stores a refresh answer.
	 *
	 * @param refreshToken The refresh token this window holds.
	 * @param refresh Sends `POST /auth/refresh-token`.
	 */
	refresh<T extends IRefreshedTokens | null>(
		refreshToken: string,
		refresh: (refreshToken: string) => Promise<T>
	): Promise<T | IRefreshedTokens> {
		return refreshTokensThroughDesktop(this.electronService.ipcRenderer, refreshToken, refresh);
	}

	/**
	 * Takes over the newer pair of this session another window got, when the main process has one.
	 *
	 * @returns Whether this window holds another pair now.
	 */
	async adoptNewerTokens(): Promise<boolean> {
		if (!this.isEnabled) {
			return false;
		}
		const held = this.store.refresh_token;
		const tokens = await newerDesktopTokens(this.electronService.ipcRenderer, held);
		// A pair stored meanwhile (a sign-in, an organization switch) is not replaced
		if (!tokens || this.store.refresh_token !== held) {
			return false;
		}
		this.store.token = tokens.token;
		this.store.refresh_token = tokens.refreshToken;
		return true;
	}

	/**
	 * Refreshes the pair this window holds, in its turn (or takes over the newer pair another window got), and stores
	 * it. For a window that starts with an access token that expired while the app was closed.
	 *
	 * @param refresh Sends `POST /auth/refresh-token`.
	 * @returns Whether this window holds another pair now.
	 * @throws What `refresh` threw, when no newer pair could take its place.
	 */
	async refreshStoredTokens(
		refresh: (refreshToken: string) => Promise<IRefreshedTokens | null>
	): Promise<boolean> {
		const held = this.store.refresh_token;
		if (!this.isEnabled || !held) {
			return false;
		}
		const tokens = await this.refresh(held, refresh);
		if (this.store.refresh_token !== held) {
			// Another request of this window stored a pair meanwhile (its refresh after a 401): that pair stays, and
			// this window holds another pair now
			return !!this.store.token && !!this.store.refresh_token;
		}
		if (!tokens?.token || !tokens.refresh_token) {
			return false;
		}
		this.store.token = tokens.token;
		this.store.refresh_token = tokens.refresh_token;
		return true;
	}
}
