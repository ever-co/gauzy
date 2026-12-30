// The services barrel reaches the whole client (the auth strategy, the cookie service, the stores); the guard only
// needs the classes as injection tokens, and every case hands it doubles.
jest.mock('../services', () => ({
	AuthService: class AuthService {},
	AuthStrategy: class AuthStrategy {},
	DesktopTokenSyncService: class DesktopTokenSyncService {},
	ElectronService: class ElectronService {},
	Store: class Store {}
}));

import { of, throwError } from 'rxjs';
import { AuthGuard } from './auth.guard';

/**
 * Q8d: the guard is the first thing a stale session meets. A check that rejected (the API unreachable, or a 401 whose
 * refresh failed) rejected the guard, the navigation ended in an error with nothing rendered, and the app's loading
 * skeleton stayed; and the URL it sent the user back to could itself be a sign-in URL.
 */
describe('AuthGuard — a session that is not, or no longer, signed in', () => {
	const route = (params: Record<string, string> = {}) => ({
		queryParamMap: { get: (key: string) => params[key] ?? null }
	});

	function guard(isAuthenticated: () => Promise<boolean>, logout = () => of(true as any)) {
		const router = { navigate: jest.fn().mockResolvedValue(true) };
		const authService = { isAuthenticated: jest.fn(isAuthenticated) };
		const authStrategy = { logout: jest.fn(logout) };
		const store = { token: null, userId: null, refresh_token: null };
		const electron = { isElectron: false };

		return {
			router,
			guard: new AuthGuard(
				router as never,
				authService as never,
				authStrategy as never,
				store as never,
				electron as never
			)
		};
	}

	afterEach(() => {
		document.cookie.split(';').forEach((cookie) => {
			document.cookie = `${cookie.split('=')[0].trim()}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
		});
	});

	it('answers a check that fails as "not signed in" and sends the user to the sign-in page', async () => {
		const { guard: subject, router } = guard(() => Promise.reject(new Error('401, refresh failed')));

		await expect(subject.canActivate(route() as never, { url: '/pages/dashboard' } as never)).resolves.toBe(false);
		expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], {
			queryParams: { returnUrl: '/pages/dashboard' }
		});
	});

	it('never names a sign-in page as the page to come back to', async () => {
		const { guard: subject, router } = guard(async () => false);
		const nested = `/auth/login?returnUrl=${encodeURIComponent('/pages/tasks')}`;

		await subject.canActivate(route() as never, { url: nested } as never);

		expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], { queryParams: { returnUrl: '/pages/tasks' } });
	});

	it('still reaches the sign-in page when the clean-up of the old session fails', async () => {
		const { guard: subject, router } = guard(
			async () => false,
			() => throwError(() => new Error('logout failed'))
		);

		await expect(subject.canActivate(route() as never, { url: '/pages/dashboard' } as never)).resolves.toBe(false);
		expect(router.navigate).toHaveBeenCalledTimes(1);
	});

	it('CONTROL: lets a signed-in session through', async () => {
		const { guard: subject, router } = guard(async () => true);

		await expect(subject.canActivate(route() as never, { url: '/pages/dashboard' } as never)).resolves.toBe(true);
		expect(router.navigate).not.toHaveBeenCalled();
	});
});

/**
 * The Gauzy window of the desktop app shares its sign-in with the timer window, and signing out here signs the timer out
 * too: before it does, it refreshes in its turn, where the main process hands it the newer pair the timer refreshed to
 * when that pair's access token is still good, and has it refresh (with that newer refresh token) otherwise.
 */
describe('AuthGuard — the Gauzy window of the desktop app', () => {
	const route = { queryParamMap: { get: () => null } } as never;
	const state = { url: '/pages/dashboard' } as never;

	function guard(checks: boolean[], sync: { isEnabled: boolean; adoptNewerTokens: jest.Mock; refreshStoredTokens: jest.Mock }) {
		const router = { navigate: jest.fn().mockResolvedValue(true) };
		const authService = {
			isAuthenticated: jest.fn(async () => checks.shift() ?? false),
			refreshToken: jest.fn(async () => ({ token: 'access-2', refresh_token: 'refresh-2' }))
		};
		const authStrategy = { logout: jest.fn(() => of(true as any)) };
		const electron = { isElectron: true, ipcRenderer: { send: jest.fn() } };
		const subject = new AuthGuard(
			router as never,
			authService as never,
			authStrategy as never,
			{ token: null, userId: null, refresh_token: null } as never,
			electron as never,
			sync as never
		);
		return { subject, router, authService, authStrategy, electron };
	}

	/** A `DesktopTokenSyncService` whose refresh in turn ends with `refreshed` (or throws it) */
	const sync = (refreshed: boolean | Error) => ({
		isEnabled: true,
		adoptNewerTokens: jest.fn(async () => true),
		refreshStoredTokens: jest.fn(async (refresh: (token: string) => Promise<unknown>) => {
			if (refreshed instanceof Error) throw refreshed;
			await refresh('refresh-1');
			return refreshed;
		})
	});

	it('refreshes in its turn and stays signed in, the timer too', async () => {
		const tokens = sync(true);
		const { subject, router, electron, authStrategy, authService } = guard([false, true], tokens);

		await expect(subject.canActivate(route, state)).resolves.toBe(true);

		expect(tokens.refreshStoredTokens).toHaveBeenCalledTimes(1);
		expect(authService.refreshToken).toHaveBeenCalledWith('refresh-1');
		expect(electron.ipcRenderer.send).not.toHaveBeenCalledWith('logout');
		expect(authStrategy.logout).not.toHaveBeenCalled();
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('never takes a newer pair over without the turn, whose access token may have expired too', async () => {
		const tokens = sync(true);
		const { subject } = guard([false, true], tokens);

		await subject.canActivate(route, state);

		expect(tokens.adoptNewerTokens).not.toHaveBeenCalled();
	});

	it.each([
		['the refresh is refused', () => sync(new Error('401'))],
		['nothing changes', () => sync(false)]
	])('signs out as before when %s', async (_, tokens) => {
		const { subject, router, electron } = guard([false, false], tokens());

		await expect(subject.canActivate(route, state)).resolves.toBe(false);

		expect(electron.ipcRenderer.send).toHaveBeenCalledWith('logout');
		expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], { queryParams: { returnUrl: '/pages/dashboard' } });
	});

	it('signs out as before when the session is still refused with the pair it got', async () => {
		const { subject, router } = guard([false, false], sync(true));

		await expect(subject.canActivate(route, state)).resolves.toBe(false);
		expect(router.navigate).toHaveBeenCalledTimes(1);
	});

	it('asks nothing in a browser', async () => {
		const tokens = { ...sync(true), isEnabled: false };
		const { subject, authService } = guard([false, true], tokens);

		await expect(subject.canActivate(route, state)).resolves.toBe(false);

		expect(tokens.refreshStoredTokens).not.toHaveBeenCalled();
		expect(tokens.adoptNewerTokens).not.toHaveBeenCalled();
		expect(authService.isAuthenticated).toHaveBeenCalledTimes(1);
	});
});
