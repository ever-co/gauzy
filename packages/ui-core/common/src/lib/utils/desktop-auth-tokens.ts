import {
	DesktopAuthTokenChannel,
	IDesktopAuthTokenReport,
	IDesktopAuthTokenRequest,
	IDesktopAuthTokens,
	IDesktopAuthTokenTurn
} from '@gauzy/contracts';

/**
 * The windows of a desktop app that hold one sign-in keep its token pair the same (see `DesktopAuthTokenChannel`).
 *
 * The API replaces a refresh token each time it is used, and answers a replaced one again only for a few seconds. The
 * Gauzy window and the timer window hold the same one: when one of them refreshed, the other held a refresh token the
 * API refuses and was signed out at its next refresh. These helpers make a window's refresh go through the main
 * process: one window refreshes at a time, and a window takes over the newer pair another one got instead of using the
 * refresh token that pair replaced. They hold no token and log none.
 */

/** The part of Electron's `ipcRenderer` the helpers use. */
export interface IDesktopTokenIpc {
	invoke(channel: string, ...args: any[]): Promise<any>;
}

/** The answer of `POST /auth/refresh-token`. */
export interface IRefreshedTokens {
	token: string;
	refresh_token: string;
}

/**
 * Refreshes the token pair as the windows of the desktop app agree on (see the file comment): waits while another
 * window refreshes, takes over the newer pair it got when the main process has one, and otherwise refreshes with
 * `refresh` and tells the main process the pair it got. When the refresh fails, it asks the main process for a newer
 * pair before giving up, and takes it over (refreshing once more with it when its access token is about to expire).
 *
 * When the main process does not take part (an app without these handlers), it refreshes with `refresh` as before.
 *
 * @param ipc The window's `ipcRenderer`.
 * @param refreshToken The refresh token the window holds.
 * @param refresh Sends `POST /auth/refresh-token` with a refresh token.
 * @returns The pair to keep, shaped as the API answers a refresh; what `refresh` answered when that was not a pair.
 * @throws What `refresh` threw, when no newer pair could take its place.
 */
export async function refreshTokensThroughDesktop<T extends IRefreshedTokens | null>(
	ipc: IDesktopTokenIpc,
	refreshToken: string,
	refresh: (refreshToken: string) => Promise<T>
): Promise<T | IRefreshedTokens> {
	const turn = await askForTurn(ipc, { refreshToken });
	if (!turn) {
		return refresh(refreshToken);
	}
	return useTurn(ipc, turn, refreshToken, refresh, true);
}

/**
 * Asks the main process for a pair of the same session newer than the one the window holds, as another window of the
 * app got it from a refresh.
 *
 * @param ipc The window's `ipcRenderer`.
 * @param refreshToken The refresh token the window holds.
 * @returns The newer pair, or null when there is none, the window holds no refresh token, or the main process does not
 *   take part.
 */
export async function newerDesktopTokens(
	ipc: IDesktopTokenIpc,
	refreshToken: string | null | undefined
): Promise<IDesktopAuthTokens | null> {
	if (!refreshToken) {
		return null;
	}
	try {
		const request: IDesktopAuthTokenRequest = { refreshToken };
		const tokens = await ipc.invoke(DesktopAuthTokenChannel.NEWER, request);
		return isTokens(tokens) ? tokens : null;
	} catch {
		return null;
	}
}

/** Runs the turn the main process gave: take over its pair, or refresh and report. */
async function useTurn<T extends IRefreshedTokens | null>(
	ipc: IDesktopTokenIpc,
	turn: IDesktopAuthTokenTurn,
	refreshToken: string,
	refresh: (refreshToken: string) => Promise<T>,
	mayRetry: boolean
): Promise<T | IRefreshedTokens> {
	if (!turn.refresh && turn.tokens) {
		// Another window refreshed already, and its access token is still good: nothing to refresh
		return { token: turn.tokens.token, refresh_token: turn.tokens.refreshToken };
	}

	const presented = turn.tokens?.refreshToken ?? refreshToken;
	// Ends this turn only, not a later one of this window
	const report: IDesktopAuthTokenReport = typeof turn.turn === 'number' ? { turn: turn.turn } : {};
	let refreshed: T;
	try {
		refreshed = await refresh(presented);
	} catch (error) {
		// Ends the turn, then asks whether another window replaced the refused refresh token meanwhile
		await tell(ipc, DesktopAuthTokenChannel.AFTER_REFRESH, report);
		const retry = mayRetry ? await askForTurn(ipc, { refreshToken: presented, onlyIfNewer: true }) : null;
		if (retry?.tokens) {
			return useTurn(ipc, retry, presented, refresh, false);
		}
		throw error;
	}

	if (refreshed?.token && refreshed?.refresh_token) {
		report.token = refreshed.token;
		report.refreshToken = refreshed.refresh_token;
	}
	await tell(ipc, DesktopAuthTokenChannel.AFTER_REFRESH, report);
	return refreshed;
}

/** Asks for the turn to refresh: null when the main process does not take part or answers something else. */
async function askForTurn(
	ipc: IDesktopTokenIpc,
	request: IDesktopAuthTokenRequest
): Promise<IDesktopAuthTokenTurn | null> {
	try {
		const turn = await ipc.invoke(DesktopAuthTokenChannel.BEFORE_REFRESH, request);
		return isTurn(turn) ? turn : null;
	} catch {
		return null;
	}
}

/** Tells the main process, whose answer the window does not need: a failure only loses the turn's early end. */
async function tell(ipc: IDesktopTokenIpc, channel: DesktopAuthTokenChannel, payload: unknown): Promise<void> {
	try {
		await ipc.invoke(channel, payload);
	} catch {
		// The main process ends the turn itself after a while
	}
}

function isTokens(value: unknown): value is IDesktopAuthTokens {
	const tokens = value as IDesktopAuthTokens;
	return (
		!!tokens &&
		typeof tokens.token === 'string' &&
		tokens.token.length > 0 &&
		typeof tokens.refreshToken === 'string' &&
		tokens.refreshToken.length > 0
	);
}

function isTurn(value: unknown): value is IDesktopAuthTokenTurn {
	const turn = value as IDesktopAuthTokenTurn;
	return (
		!!turn &&
		typeof turn.refresh === 'boolean' &&
		(turn.tokens === null || isTokens(turn.tokens)) &&
		(turn.turn === undefined || typeof turn.turn === 'number')
	);
}
