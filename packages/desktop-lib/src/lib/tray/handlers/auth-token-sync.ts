import {
	DesktopAuthTokenChannel,
	IDesktopAuthTokenReport,
	IDesktopAuthTokenRequest,
	IDesktopAuthTokens,
	IDesktopAuthTokenTurn
} from '@gauzy/contracts';
import { createHash } from 'node:crypto';
import { ipcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { IConfigStore, IWindowService } from '../interfaces';

/**
 * How long a window may hold the turn to refresh before another one gets it: longer than the desktop apps wait for a
 * request (80 s), so a slow refresh is not overlapped by another window's.
 */
export const REFRESH_TURN_TIMEOUT_MS = 90 * 1000;

/** An access token with less time left is refreshed, not handed over: the timer refreshes 5 minutes before expiry. */
export const MIN_ACCESS_TOKEN_TIME_LEFT_MS = 5 * 60 * 1000;

/** How many refresh tokens replaced by the stored one are remembered (see `AuthTokenSync`). */
const MAX_PREDECESSORS = 16;

/** What a token tells about the session it belongs to, read without checking its signature. */
export interface IAuthTokenClaims {
	userId: string | null;
	tenantId: string | null;
	organizationId: string | null;
	/** The session (one sign-in) the token belongs to; null for a token minted before sessions were named. */
	sessionId: string | null;
	/** When it was issued, in seconds. */
	issuedAt: number | null;
	/** When it expires, in seconds. */
	expiresAt: number | null;
}

/**
 * Reads the claims of a JWT, without checking its signature: the API checks it. They only tell apart pairs the windows
 * of this app got from the API, never whether a token is trusted.
 *
 * @returns The claims, or null for what is not a JWT.
 */
export function readTokenClaims(token: unknown): IAuthTokenClaims | null {
	if (typeof token !== 'string') {
		return null;
	}
	const parts = token.split('.');
	if (parts.length !== 3) {
		return null;
	}
	try {
		const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
		if (!payload || typeof payload !== 'object') {
			return null;
		}
		const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
		const seconds = (value: unknown): number | null => (typeof value === 'number' && isFinite(value) ? value : null);
		return {
			userId: text(payload.userId) ?? text(payload.id) ?? text(payload.sub),
			tenantId: text(payload.tenantId),
			organizationId: text(payload.organizationId),
			sessionId: text(payload.sessionId),
			issuedAt: seconds(payload.iat),
			expiresAt: seconds(payload.exp)
		};
	} catch {
		return null;
	}
}

/**
 * Whether two refresh tokens belong to the same sign-in: the same user, workspace and organization, and the same
 * session when both name one. A window never takes over a pair of another user, workspace or organization (the timer
 * switched to another organization than the Gauzy window shows, for instance).
 */
export function isSameSession(a: IAuthTokenClaims, b: IAuthTokenClaims): boolean {
	return (
		!!a.userId &&
		a.userId === b.userId &&
		a.tenantId === b.tenantId &&
		a.organizationId === b.organizationId &&
		(!a.sessionId || !b.sessionId || a.sessionId === b.sessionId)
	);
}

/**
 * Whether `candidate` is a refresh token of the same sign-in issued after `held`.
 *
 * `iat` counts seconds, so two refreshes within one second give refresh tokens with the same `iat`. An equal `iat`
 * alone orders nothing: `candidate` is newer then only when `heldWasReplaced` (`held` is known to be one that
 * `candidate` replaced).
 */
export function isNewerRefreshToken(candidate: string, held: string, heldWasReplaced = false): boolean {
	const a = readTokenClaims(candidate);
	const b = readTokenClaims(held);
	if (!a || !b || a.issuedAt === null || b.issuedAt === null || candidate === held || !isSameSession(a, b)) {
		return false;
	}
	return a.issuedAt > b.issuedAt || (a.issuedAt === b.issuedAt && heldWasReplaced);
}

/** A token's SHA-256 digest: what is remembered of a refresh token, never the token itself. */
function digest(token: string): string {
	return createHash('sha256').update(token).digest('base64');
}

/** Whether an access token has more than {@link MIN_ACCESS_TOKEN_TIME_LEFT_MS} left. */
export function hasTimeLeft(token: string, now = Date.now()): boolean {
	const expiresAt = readTokenClaims(token)?.expiresAt;
	return typeof expiresAt === 'number' && expiresAt * 1000 - now > MIN_ACCESS_TOKEN_TIME_LEFT_MS;
}

/** The window refreshing now. */
interface IRefreshTurn {
	/** Which turn this is: only the report of this turn ends it. */
	id: number;
	holder: WebContents;
	holderId: number;
	released: Promise<void>;
	release: () => void;
	timer: ReturnType<typeof setTimeout>;
	/** Ends the turn when its window closes or loads another page: its refresh can no longer report. */
	onGone: () => void;
	/** The digest of the refresh token the window refreshes with in this turn: the pair it reports replaced it. */
	presented: string | null;
}

/** The refresh tokens the stored one replaced, as far as this run of the app saw. */
interface ILineage {
	/** The digest of the stored refresh token these belong to. */
	of: string;
	/** Their digests, the latest last. */
	predecessors: string[];
}

/**
 * Keeps the token pair of one sign-in the same in every window of the app (see `DesktopAuthTokenChannel`).
 *
 * The Gauzy window hands its sign-in to the timer window, so both hold the same refresh token, and the API replaces a
 * refresh token each time it is used (answering a replaced one again for a few seconds only). Without this, the window
 * that did not refresh held a refresh token the API refuses, and its session ended at its next refresh.
 *
 * - A window refreshes in its turn only: another refresh asked for meanwhile (by another window, or by the same one, as
 *   the timer's own refresh and the one after a refused request can overlap) waits, then takes over the pair it got.
 * - The pair a window got is kept in the auth store the main process keeps the sign-in in (`auth.token`,
 *   `auth.refreshToken`), so it survives a restart, and the other windows are told to take it over.
 * - A window is only ever given a pair of its own sign-in issued after the one it holds, and none after a logout.
 * - Two refreshes within one second give pairs with the same `iat`. The turns tell them apart: a pair a turn got
 *   replaced the refresh token that turn refreshed with. So a pair of the same second as the stored one is only kept
 *   when its turn refreshed with the stored refresh token (a late report, or a turn that used another refresh token,
 *   could bring an older pair back), and the refresh tokens the stored one replaced are remembered (their digests,
 *   in memory only), so a window holding one of them is given the stored pair. That memory belongs to the stored
 *   pair: it is forgotten when a logout is seen and when another pair is stored (a sign-in). After a restart it is
 *   empty, and the pairs a window holds are told from the stored one by their `iat` alone, as without it.
 *
 * Only the app's own windows are answered. No token is logged.
 */
export class AuthTokenSync {
	/** The one of the app's windows, once set up by {@link AuthTokenSync.setupForApp}. */
	private static app: AuthTokenSync | null = null;

	private turn: IRefreshTurn | null = null;
	private turnsGiven = 0;
	private lineage: ILineage | null = null;

	constructor(private readonly store: IConfigStore, private readonly windowService: IWindowService) {}

	/**
	 * Sets up the token sync of the app's windows, once, and returns it. An app calls it before it loads its first
	 * window: a window that starts with a stored sign-in whose access token has expired refreshes it at once, and
	 * without these handlers every window refreshes the same refresh token on its own, the API refuses all but the
	 * first, and the window refused signs the app out. The tray, created again on each server start, takes this one
	 * over and leaves it set up, so a refresh running meanwhile keeps its turn.
	 */
	static setupForApp(store: IConfigStore, windowService: IWindowService): AuthTokenSync {
		if (!AuthTokenSync.app) {
			AuthTokenSync.app = new AuthTokenSync(store, windowService);
			AuthTokenSync.app.setupHandlers();
		}
		return AuthTokenSync.app;
	}

	setupHandlers(): void {
		this.removeHandlers();
		ipcMain.handle(DesktopAuthTokenChannel.BEFORE_REFRESH, (event, request: IDesktopAuthTokenRequest) =>
			this.isOwnWindow(event) ? this.beforeRefresh(event.sender, request) : null
		);
		ipcMain.handle(DesktopAuthTokenChannel.AFTER_REFRESH, (event, report: IDesktopAuthTokenReport) => {
			if (this.isOwnWindow(event)) {
				this.afterRefresh(event.sender, report);
			}
		});
		ipcMain.handle(DesktopAuthTokenChannel.NEWER, (event, request: IDesktopAuthTokenRequest) =>
			this.isOwnWindow(event) ? this.newerThan(request?.refreshToken) : null
		);
	}

	removeHandlers(): void {
		ipcMain.removeHandler(DesktopAuthTokenChannel.BEFORE_REFRESH);
		ipcMain.removeHandler(DesktopAuthTokenChannel.AFTER_REFRESH);
		ipcMain.removeHandler(DesktopAuthTokenChannel.NEWER);
		this.releaseTurn();
	}

	/**
	 * A window hands its sign-in over (`auth_success`): when the pair it hands over is an older pair of the sign-in
	 * kept here (it loaded its own stored pair, which another window has replaced since), the newer pair is handed over
	 * instead, so the timer is not given a refresh token the API refuses.
	 *
	 * @returns The hand-over with the newer pair, or null when it is kept as it is.
	 */
	upgradeHandover<T extends { token?: string; refreshToken?: string }>(handover: T): T | null {
		const newer = this.newerThan(handover?.refreshToken);
		return newer ? { ...handover, token: newer.token, refreshToken: newer.refreshToken } : null;
	}

	/** Tells the app's windows, but `except`, that the pair changed. Carries no token: each asks for it. */
	notifyWindows(except?: WebContents): void {
		for (const contents of this.ownWebContents()) {
			if (except && contents.id === except.id) {
				continue;
			}
			try {
				contents.send(DesktopAuthTokenChannel.CHANGED);
			} catch {
				// A window closing meanwhile
			}
		}
	}

	/**
	 * Waits while a refresh runs, the window's own ones included, then hands over a newer pair or gives the turn to
	 * refresh.
	 */
	private async beforeRefresh(sender: WebContents, request: IDesktopAuthTokenRequest): Promise<IDesktopAuthTokenTurn> {
		while (this.turn) {
			await this.turn.released;
		}

		const newer = this.newerThan(request?.refreshToken);
		if (newer && hasTimeLeft(newer.token)) {
			return { tokens: newer, refresh: false };
		}
		if (!newer && request?.onlyIfNewer) {
			return { tokens: null, refresh: false };
		}
		// The window refreshes with the newer pair handed over, or else with its own
		const presented = newer?.refreshToken ?? request?.refreshToken;
		return {
			tokens: newer,
			refresh: true,
			turn: this.takeTurn(sender, typeof presented === 'string' ? digest(presented) : null)
		};
	}

	/** Ends the turn the report names, and keeps the pair it got and tells the other windows. */
	private afterRefresh(sender: WebContents, report: IDesktopAuthTokenReport): void {
		const ended = typeof report?.turn === 'number' ? this.releaseTurn(sender.id, report.turn) : null;

		const token = report?.token;
		const refreshToken = report?.refreshToken;
		const got = readTokenClaims(refreshToken);
		if (!got || !readTokenClaims(token)) {
			// A failed refresh: it only ends the turn
			return;
		}

		const auth = this.store.get('auth');
		const predecessors = this.predecessorsOf(auth);
		const kept = auth && !auth.isLogout ? readTokenClaims(auth.refreshToken) : null;
		// Only the pair of the sign-in kept here, and never an older one: after a logout, or for another sign-in (the
		// window switched organization), nothing is kept or handed over
		if (!kept || refreshToken === auth.refreshToken || !isSameSession(got, kept)) {
			return;
		}
		if (got.issuedAt === null || kept.issuedAt === null || got.issuedAt < kept.issuedAt) {
			return;
		}
		// Of the same second, only the pair of a turn that refreshed with the stored refresh token, so it replaced that
		// one: a late report, or one of a turn that refreshed with another refresh token, could bring an older one back
		const stored = digest(auth.refreshToken);
		if (got.issuedAt === kept.issuedAt && ended?.presented !== stored) {
			return;
		}

		const replaced = ended?.presented && ended.presented !== stored ? [stored, ended.presented] : [stored];
		const remembered = [...predecessors.filter((one) => !replaced.includes(one)), ...replaced];
		this.lineage = { of: digest(refreshToken), predecessors: remembered.slice(-MAX_PREDECESSORS) };
		this.store.updateAuthSetting({ token, refreshToken });
		this.notifyWindows(sender);
	}

	/** The pair kept here, when it is a newer pair of the sign-in `refreshToken` belongs to. */
	private newerThan(refreshToken: unknown): IDesktopAuthTokens | null {
		if (typeof refreshToken !== 'string' || !refreshToken) {
			return null;
		}
		const auth = this.store.get('auth');
		const predecessors = this.predecessorsOf(auth);
		if (!auth || auth.isLogout || typeof auth.token !== 'string' || typeof auth.refreshToken !== 'string') {
			return null;
		}
		const replaced = predecessors.length > 0 && predecessors.includes(digest(refreshToken));
		if (!isNewerRefreshToken(auth.refreshToken, refreshToken, replaced)) {
			return null;
		}
		return { token: auth.token, refreshToken: auth.refreshToken };
	}

	/**
	 * The digests of the refresh tokens the stored one replaced. Forgets them after a logout, and once another pair was
	 * stored than the one they belong to (a sign-in).
	 */
	private predecessorsOf(auth: { isLogout?: boolean; refreshToken?: unknown } | null | undefined): string[] {
		if (!this.lineage) {
			return [];
		}
		const stored = auth && !auth.isLogout && typeof auth.refreshToken === 'string' ? auth.refreshToken : null;
		if (!stored || digest(stored) !== this.lineage.of) {
			this.lineage = null;
			return [];
		}
		return this.lineage.predecessors;
	}

	/**
	 * @param presented The digest of the refresh token the window refreshes with.
	 * @returns The new turn's id.
	 */
	private takeTurn(sender: WebContents, presented: string | null): number {
		this.releaseTurn();
		const id = ++this.turnsGiven;
		const holderId = sender.id;
		let release: () => void = () => undefined;
		const released = new Promise<void>((resolve) => (release = resolve));
		const timer = setTimeout(() => this.releaseTurn(holderId, id), REFRESH_TURN_TIMEOUT_MS);
		// A window closed, crashed or reloaded in its turn gives it up at once
		const onGone = () => this.releaseTurn(holderId, id);
		this.turn = { id, holder: sender, holderId, released, release, timer, onGone, presented };
		sender.once('destroyed', onGone);
		sender.on('did-navigate', onGone);
		return id;
	}

	/**
	 * Ends the turn: only the one of `holderId` and `id` when given.
	 *
	 * @returns The turn ended, or null when it was not that one.
	 */
	private releaseTurn(holderId?: number, id?: number): IRefreshTurn | null {
		const turn = this.turn;
		if (!turn || (holderId !== undefined && turn.holderId !== holderId) || (id !== undefined && turn.id !== id)) {
			return null;
		}
		this.turn = null;
		clearTimeout(turn.timer);
		try {
			if (!turn.holder.isDestroyed()) {
				turn.holder.removeListener('destroyed', turn.onGone);
				turn.holder.removeListener('did-navigate', turn.onGone);
			}
		} catch {
			// Gone already
		}
		turn.release();
		return turn;
	}

	/**
	 * Whether a message comes from the top frame of one of the app's own windows (those registered with the window
	 * manager): not from another web page, nor from a frame inside a window.
	 */
	private isOwnWindow(event: IpcMainInvokeEvent): boolean {
		const sender = event?.sender;
		const frame = event?.senderFrame;
		if (!sender || !frame || frame.parent !== null) {
			return false;
		}
		return this.ownWebContents().some((contents) => contents.id === sender.id);
	}

	private ownWebContents(): WebContents[] {
		return this.windowService.getAllWebContents().filter((contents) => !contents.isDestroyed());
	}
}
