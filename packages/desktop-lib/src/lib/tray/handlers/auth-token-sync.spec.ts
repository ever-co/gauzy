/**
 * The Gauzy window hands its sign-in to the timer window, so both hold the same refresh token, and the API replaces a
 * refresh token each time it is used. The main process lets one window refresh at a time, keeps the pair it got and
 * hands it to the other windows, so neither is left with a refresh token the API refuses.
 */
const handlers = new Map<string, (...args: any[]) => any>();
jest.mock(
	'electron',
	() => ({
		ipcMain: {
			handle: (channel: string, handler: (...args: any[]) => any) => {
				if (handlers.has(channel)) {
					throw new Error(`Attempted to register a second handler for '${channel}'`);
				}
				handlers.set(channel, handler);
			},
			removeHandler: (channel: string) => handlers.delete(channel)
		}
	}),
	{ virtual: true }
);

import { DesktopAuthTokenChannel } from '@gauzy/contracts';
import { AuthTokenSync, isNewerRefreshToken, readTokenClaims, REFRESH_TURN_TIMEOUT_MS } from './auth-token-sync';

/** A JWT with these claims; the signature is never checked here. */
const jwt = (claims: Record<string, unknown>) =>
	[
		Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
		Buffer.from(JSON.stringify(claims)).toString('base64url'),
		'signature'
	].join('.');

const now = () => Math.floor(Date.now() / 1000);
const session = { id: 'user-1', tenantId: 'tenant-1', organizationId: 'org-1', sessionId: 'session-1' };

/** A pair of the session issued `age` seconds ago; its access token expires in `expiresIn` seconds. */
const pair = (age: number, expiresIn = 3600, claims: Record<string, unknown> = {}) => ({
	token: jwt({ ...session, ...claims, iat: now() - age, exp: now() + expiresIn, kind: 'access' }),
	refreshToken: jwt({ ...session, ...claims, iat: now() - age, exp: now() + 7 * 86400 })
});

/**
 * The pair a refresh at second `iat` gave: `tokenId` tells apart the pairs of one second, as in the API's tokens. Its
 * access token expires in `expiresIn` seconds.
 */
const rotation = (iat: number, tokenId: string, expiresIn = 3600) => ({
	token: jwt({ ...session, tokenId, iat, exp: now() + expiresIn, kind: 'access' }),
	refreshToken: jwt({ ...session, tokenId, iat, exp: now() + 7 * 86400 })
});

const contents = (id: number) => {
	const listeners: Record<string, () => void> = {};
	let destroyed = false;
	const listen = (name: string, listener: () => void) => (listeners[name] = listener);
	return {
		id,
		isDestroyed: jest.fn(() => destroyed),
		send: jest.fn(),
		once: jest.fn(listen),
		on: jest.fn(listen),
		removeListener: jest.fn((name: string) => delete listeners[name]),
		destroy() {
			destroyed = true;
			listeners['destroyed']?.();
		},
		/** The window loads another page (a reload) */
		navigate() {
			listeners['did-navigate']?.();
		}
	};
};

/** The answer of a turn to refresh, whatever its number */
const turnToRefresh = (tokens: unknown = null) => ({ tokens, refresh: true, turn: expect.any(Number) });

describe('AuthTokenSync', () => {
	let auth: Record<string, any>;
	let store: { get: jest.Mock; updateAuthSetting: jest.Mock };
	let timer: ReturnType<typeof contents>;
	let gauzy: ReturnType<typeof contents>;
	let settings: ReturnType<typeof contents>;
	let sync: AuthTokenSync;

	const from = (sender: { id: number }, frame: { parent: unknown } = { parent: null }) => ({
		sender,
		senderFrame: frame
	});
	const invoke = (channel: DesktopAuthTokenChannel, event: unknown, payload?: unknown) =>
		handlers.get(channel)(event, payload);

	beforeEach(() => {
		handlers.clear();
		const kept = pair(60);
		auth = { userId: 'user-1', token: kept.token, refreshToken: kept.refreshToken, isLogout: false };
		store = {
			get: jest.fn((key: string) => (key === 'auth' ? auth : undefined)),
			updateAuthSetting: jest.fn((values: Record<string, unknown>) => (auth = { ...auth, ...values }))
		};
		timer = contents(1);
		gauzy = contents(2);
		settings = contents(3);
		const windows = { getAllWebContents: () => [timer, gauzy, settings] };
		sync = new AuthTokenSync(store as any, windows as any);
		sync.setupHandlers();
	});

	afterEach(() => {
		sync.removeHandlers();
		jest.useRealTimers();
	});

	it('is set up once for the app, before the windows load, and each later call (a tray) gets the same one', async () => {
		sync.removeHandlers();
		const windows = { getAllWebContents: () => [timer, gauzy, settings] };

		const app = AuthTokenSync.setupForApp(store as any, windows as any);
		// A boot refresh of the timer takes the turn before the tray exists
		const turn = await invoke(DesktopAuthTokenChannel.BEFORE_REFRESH, from(timer), {
			refreshToken: auth.refreshToken
		});
		// The tray (created again on each server start) gets the same one; registering it twice would throw
		expect(AuthTokenSync.setupForApp({ get: jest.fn() } as any, windows as any)).toBe(app);

		// The Gauzy window starts with the same stored pair: it waits for the timer's turn, then takes over its pair
		const gauzyTurn = invoke(DesktopAuthTokenChannel.BEFORE_REFRESH, from(gauzy), {
			refreshToken: auth.refreshToken
		});
		const got = pair(0);
		await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { turn: turn.turn, ...got });
		expect(await gauzyTurn).toEqual({ tokens: got, refresh: false });

		app.removeHandlers();
		sync.setupHandlers();
	});

	it('registers its channels again without throwing, and removes them', () => {
		expect(() => sync.setupHandlers()).not.toThrow();
		expect([...handlers.keys()].sort()).toEqual([
			'AUTH_TOKENS_AFTER_REFRESH',
			'AUTH_TOKENS_BEFORE_REFRESH',
			'AUTH_TOKENS_NEWER'
		]);

		sync.removeHandlers();
		expect(handlers.size).toBe(0);
	});

	describe('only answers the top frame of the app’s own windows', () => {
		const older = pair(600);

		it('answers nothing to a window the window manager does not know', async () => {
			const stranger = contents(99);

			expect(await invoke(DesktopAuthTokenChannel.NEWER, from(stranger), older)).toBeNull();
			expect(await invoke(DesktopAuthTokenChannel.BEFORE_REFRESH, from(stranger), older)).toBeNull();
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(stranger), pair(0));

			expect(store.updateAuthSetting).not.toHaveBeenCalled();
		});

		it('answers nothing to a frame inside an own window', async () => {
			const event = from(gauzy, { parent: { url: 'file:///index.html' } });

			expect(await invoke(DesktopAuthTokenChannel.NEWER, event, older)).toBeNull();
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, event, pair(0));

			expect(store.updateAuthSetting).not.toHaveBeenCalled();
		});

		it('answers nothing without a sender frame', async () => {
			expect(await invoke(DesktopAuthTokenChannel.NEWER, { sender: gauzy }, older)).toBeNull();
		});
	});

	describe('NEWER', () => {
		it('hands over the kept pair when it is a newer pair of the same session', async () => {
			const older = pair(600);

			expect(await invoke(DesktopAuthTokenChannel.NEWER, from(gauzy), { refreshToken: older.refreshToken })).toEqual({
				token: auth.token,
				refreshToken: auth.refreshToken
			});
		});

		it.each([
			['the same pair', () => auth.refreshToken],
			['a newer pair', () => pair(0).refreshToken],
			['another user', () => pair(600, 3600, { id: 'user-2' }).refreshToken],
			['another organization', () => pair(600, 3600, { organizationId: 'org-2' }).refreshToken],
			['another workspace', () => pair(600, 3600, { tenantId: 'tenant-2' }).refreshToken],
			['another session', () => pair(600, 3600, { sessionId: 'session-2' }).refreshToken],
			['what is not a JWT', () => 'not-a-jwt'],
			['nothing', () => undefined]
		])('hands nothing over for %s', async (_, held) => {
			expect(await invoke(DesktopAuthTokenChannel.NEWER, from(gauzy), { refreshToken: held() })).toBeNull();
		});

		it('hands nothing over after a logout', async () => {
			auth.isLogout = true;

			expect(
				await invoke(DesktopAuthTokenChannel.NEWER, from(gauzy), { refreshToken: pair(600).refreshToken })
			).toBeNull();
		});
	});

	describe('a refresh', () => {
		/** Asks for the turn to refresh with the refresh token kept now */
		const askTurn = (sender: ReturnType<typeof contents>, refreshToken: string = auth.refreshToken) =>
			invoke(DesktopAuthTokenChannel.BEFORE_REFRESH, from(sender), { refreshToken });

		/** Lets the waiting handlers run */
		const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

		it('gives the turn when nothing newer is kept', async () => {
			expect(await askTurn(timer)).toEqual(turnToRefresh());
		});

		it('keeps the pair the window got and tells the other windows, without a token', async () => {
			const { turn } = await askTurn(timer);
			const refreshed = pair(0);

			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { ...refreshed, turn });

			expect(store.updateAuthSetting).toHaveBeenCalledWith(refreshed);
			expect(gauzy.send).toHaveBeenCalledWith(DesktopAuthTokenChannel.CHANGED);
			expect(settings.send).toHaveBeenCalledWith(DesktopAuthTokenChannel.CHANGED);
			expect(timer.send).not.toHaveBeenCalled();
		});

		it('lets the other window take over that pair when both refresh at once: it waits, then does not refresh', async () => {
			const held = auth.refreshToken;
			const { turn } = await askTurn(timer, held);

			let gauzyTurn: unknown;
			const waiting = askTurn(gauzy, held).then((answer: unknown) => (gauzyTurn = answer));
			await flush();
			expect(gauzyTurn).toBeUndefined();

			const refreshed = pair(0);
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { ...refreshed, turn });
			await waiting;

			expect(gauzyTurn).toEqual({ tokens: refreshed, refresh: false });
		});

		it('queues a second refresh of the same window (its own and the one after a 401) behind the first', async () => {
			const held = auth.refreshToken;
			const { turn } = await askTurn(timer, held);

			let second: unknown;
			const waiting = askTurn(timer, held).then((answer: unknown) => (second = answer));
			await flush();
			expect(second).toBeUndefined();

			const refreshed = pair(0);
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { ...refreshed, turn });
			await waiting;

			// It takes over the pair the first one got instead of presenting the refresh token that pair replaced
			expect(second).toEqual({ tokens: refreshed, refresh: false });
		});

		it('ends only the turn a report names: a late report of an earlier turn does not end the next one', async () => {
			const first = await askTurn(timer);
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { turn: first.turn });
			const second = await askTurn(timer);
			expect(second.turn).not.toBe(first.turn);

			let gauzyTurn: unknown;
			const waiting = askTurn(gauzy).then((answer: unknown) => (gauzyTurn = answer));
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { turn: first.turn });
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), {});
			await flush();
			expect(gauzyTurn).toBeUndefined();

			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { turn: second.turn });
			await waiting;
			expect(gauzyTurn).toEqual(turnToRefresh());
		});

		it('does not let another window end a turn', async () => {
			const { turn } = await askTurn(timer);

			let settingsTurn: unknown;
			const waiting = askTurn(settings).then((answer: unknown) => (settingsTurn = answer));
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(gauzy), { turn });
			await flush();
			expect(settingsTurn).toBeUndefined();

			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { turn });
			await waiting;
		});

		it('gives the turn with the kept pair when its access token is about to expire', async () => {
			const kept = pair(60, 60);
			auth = { ...auth, ...kept };

			expect(await askTurn(gauzy, pair(600).refreshToken)).toEqual(turnToRefresh(kept));
		});

		it('gives no turn after a failed refresh when nothing newer is kept', async () => {
			expect(
				await invoke(DesktopAuthTokenChannel.BEFORE_REFRESH, from(gauzy), {
					refreshToken: auth.refreshToken,
					onlyIfNewer: true
				})
			).toEqual({ tokens: null, refresh: false });

			// No turn was taken: the timer is not kept waiting
			expect(await askTurn(timer)).toEqual(turnToRefresh());
		});

		it('ends the turn of a failed refresh without keeping anything', async () => {
			const { turn } = await askTurn(timer);
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { turn });

			expect(store.updateAuthSetting).not.toHaveBeenCalled();
			expect(await askTurn(gauzy)).toEqual(turnToRefresh());
		});

		it('ends the turn of a window closed in its turn', async () => {
			await askTurn(timer);
			const waiting = askTurn(gauzy);

			timer.destroy();

			await expect(waiting).resolves.toEqual(turnToRefresh());
		});

		it('ends the turn of a window that loads another page in its turn (its refresh can no longer report)', async () => {
			await askTurn(timer);
			const waiting = askTurn(timer);

			timer.navigate();

			await expect(waiting).resolves.toEqual(turnToRefresh());
		});

		it('ends a turn that is never ended after a while', async () => {
			jest.useFakeTimers();
			await askTurn(timer);
			const waiting = askTurn(gauzy);

			jest.advanceTimersByTime(REFRESH_TURN_TIMEOUT_MS);

			await expect(waiting).resolves.toEqual(turnToRefresh());
		});

		it.each([
			['an older pair', () => pair(600)],
			['a pair of another organization', () => pair(0, 3600, { organizationId: 'org-2' })],
			['a pair of another session', () => pair(0, 3600, { sessionId: 'session-2' })],
			['what is not a pair', () => ({ token: 'a', refreshToken: 'b' })]
		])('keeps nothing for %s', async (_, got) => {
			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), got());

			expect(store.updateAuthSetting).not.toHaveBeenCalled();
			expect(gauzy.send).not.toHaveBeenCalled();
		});

		it('keeps nothing after a logout', async () => {
			auth.isLogout = true;

			await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), pair(0));

			expect(store.updateAuthSetting).not.toHaveBeenCalled();
		});

		describe('two refreshes within one second (their pairs have the same `iat`)', () => {
			const second = now() - 60;
			const first = rotation(second, 'token-1');
			const next = rotation(second, 'token-2');

			/** The window refreshes in its turn with `held`, and reports `got` */
			const refresh = async (sender: ReturnType<typeof contents>, held: string, got: object) => {
				const { turn } = await askTurn(sender, held);
				await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(sender), { ...got, turn });
			};
			const newerThan = (held: string) =>
				invoke(DesktopAuthTokenChannel.NEWER, from(gauzy), { refreshToken: held });

			beforeEach(() => {
				auth = { ...auth, ...first };
			});

			it('gives a window holding the first pair the second one', async () => {
				await refresh(timer, first.refreshToken, next);

				expect(store.updateAuthSetting).toHaveBeenCalledWith(next);
				expect(await newerThan(first.refreshToken)).toEqual(next);
				expect(await askTurn(gauzy, first.refreshToken)).toEqual({ tokens: next, refresh: false });
				expect(sync.upgradeHandover({ ...first })).toEqual(next);
			});

			it('follows the pair a turn hands over, and several refreshes', async () => {
				// The stored access token is about to expire: the window is given the stored pair and refreshes with it
				const expiring = rotation(second, 'token-1', 60);
				const older = pair(600);
				const last = rotation(second, 'token-3');
				auth = { ...auth, ...expiring };

				const handed = await askTurn(gauzy, older.refreshToken);
				expect(handed).toEqual(turnToRefresh(expiring));
				await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(gauzy), { ...next, turn: handed.turn });
				await refresh(timer, next.refreshToken, last);

				expect(auth.refreshToken).toBe(last.refreshToken);
				for (const held of [expiring, next, older]) {
					expect(await newerThan(held.refreshToken)).toEqual(last);
				}
			});

			it('does not let a late or a foreign report of that second put an older pair back', async () => {
				const stale = rotation(second, 'token-0');
				const unknown = rotation(second, 'token-9');
				const { turn } = await askTurn(timer, first.refreshToken);
				await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { ...next, turn });
				store.updateAuthSetting.mockClear();

				// A late report of the turn that ended, and a report naming no turn
				await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), { ...stale, turn });
				await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(gauzy), stale);
				// A turn that refreshed with a refresh token of that second the stored one is not known to replace
				await refresh(settings, unknown.refreshToken, stale);

				expect(store.updateAuthSetting).not.toHaveBeenCalled();
				expect(auth.refreshToken).toBe(next.refreshToken);
				// Nor is the stored pair given for such a refresh token: it may be the newer one
				expect(await newerThan(unknown.refreshToken)).toBeNull();
			});

			it('forgets which refresh tokens the stored one replaced after a logout', async () => {
				await refresh(timer, first.refreshToken, next);

				auth.isLogout = true;
				expect(await newerThan(first.refreshToken)).toBeNull();

				// The same pair is signed in again (as the timer's start-up check does)
				auth.isLogout = false;
				expect(await newerThan(first.refreshToken)).toBeNull();
			});

			it('forgets them when a pair no refresh here made is stored (a sign-in)', async () => {
				await refresh(timer, first.refreshToken, next);

				auth = { ...auth, ...rotation(second, 'token-5') };
				expect(await newerThan(first.refreshToken)).toBeNull();
				expect(await newerThan(next.refreshToken)).toBeNull();

				// Even once the pair they belonged to is stored again
				auth = { ...auth, ...next };
				expect(await newerThan(first.refreshToken)).toBeNull();
			});

			it('changes nothing for pairs of different seconds', async () => {
				// A report naming no turn keeps the pair of a later second, as before
				const later = rotation(second + 1, 'token-7');
				await invoke(DesktopAuthTokenChannel.AFTER_REFRESH, from(timer), later);
				expect(store.updateAuthSetting).toHaveBeenCalledWith(later);

				// A window holding a pair of an earlier second is given it, whatever it holds
				expect(await newerThan(first.refreshToken)).toEqual(later);
				expect(await newerThan(pair(600).refreshToken)).toEqual(later);

				// A pair of an earlier second is not kept, even from a turn that refreshed with the stored one
				await refresh(timer, later.refreshToken, rotation(second, 'token-8'));
				expect(auth.refreshToken).toBe(later.refreshToken);
			});

			it('orders refresh tokens of one second only by the one known to have been replaced', () => {
				const later = rotation(second + 1, 'token-7');
				const otherSession = jwt({ ...session, sessionId: 'session-2', tokenId: 'token-6', iat: second });

				expect(isNewerRefreshToken(next.refreshToken, first.refreshToken)).toBe(false);
				expect(isNewerRefreshToken(next.refreshToken, first.refreshToken, true)).toBe(true);
				expect(isNewerRefreshToken(next.refreshToken, next.refreshToken, true)).toBe(false);
				expect(isNewerRefreshToken(otherSession, first.refreshToken, true)).toBe(false);
				expect(isNewerRefreshToken(later.refreshToken, first.refreshToken)).toBe(true);
				expect(isNewerRefreshToken(first.refreshToken, later.refreshToken, true)).toBe(false);
			});
		});
	});

	describe('a hand-over', () => {
		it('is upgraded to the kept pair when it hands over an older pair of the same session', () => {
			const older = pair(600);

			expect(sync.upgradeHandover({ userId: 'user-1', ...older })).toEqual({
				userId: 'user-1',
				token: auth.token,
				refreshToken: auth.refreshToken
			});
		});

		it('is kept as it is for a new sign-in', () => {
			expect(sync.upgradeHandover({ userId: 'user-1', ...pair(0, 3600, { sessionId: 'session-2' }) })).toBeNull();
			expect(sync.upgradeHandover({ userId: 'user-1', ...pair(0) })).toBeNull();
			expect(sync.upgradeHandover({ userId: 'user-1' } as { token?: string; refreshToken?: string })).toBeNull();
		});
	});

	it('reads the claims of a JWT without its signature, and nothing from anything else', () => {
		expect(readTokenClaims(jwt({ userId: 'user-1', tenantId: 't', iat: 5, exp: 9 }))).toEqual({
			userId: 'user-1',
			tenantId: 't',
			organizationId: null,
			sessionId: null,
			issuedAt: 5,
			expiresAt: 9
		});
		expect(readTokenClaims('a.b')).toBeNull();
		expect(readTokenClaims('a.%%%.c')).toBeNull();
		expect(readTokenClaims(42)).toBeNull();
	});
});
