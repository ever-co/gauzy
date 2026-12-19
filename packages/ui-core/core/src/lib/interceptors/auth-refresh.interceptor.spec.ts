import { HttpClient, HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { DesktopAuthTokenChannel } from '@gauzy/contracts';
import { AuthService } from '../services/auth/auth.service';
import { ElectronService } from '../services/auth/electron.service';
import { Store } from '../services/store/store.service';
import { AuthRefreshInterceptor } from './auth-refresh.interceptor';

/**
 * Q8d: a stale session (a token from before a demo reseed) stayed on the dashboard skeleton at
 * `/auth/login?returnUrl=/auth/login?returnUrl=…`. Every request of the session failed with 401, its refresh failed,
 * and each failure redirected with `returnUrl: router.url` — the second one from the sign-in page the first had just
 * opened, wrapping it in itself, and each redirect superseding the navigation before it.
 */
describe('AuthRefreshInterceptor — the redirect when a session cannot be refreshed', () => {
	let http: HttpClient;
	let backend: HttpTestingController;
	let router: {
		url: string;
		navigate: jest.Mock;
		getCurrentNavigation: jest.Mock;
		serializeUrl: (tree: any) => string;
	};

	beforeEach(() => {
		router = {
			url: '/pages/dashboard',
			navigate: jest.fn().mockResolvedValue(true),
			getCurrentNavigation: jest.fn().mockReturnValue(null),
			serializeUrl: (tree: any) => String(tree)
		};

		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(withInterceptorsFromDi()),
				provideHttpClientTesting(),
				{ provide: Store, useValue: { token: 'a.stale.token', refresh_token: 'a.stale.refresh' } },
				{
					provide: AuthService,
					useValue: { refreshToken: jest.fn().mockRejectedValue(new Error('refresh token expired')) }
				},
				{ provide: Router, useValue: router },
				{ provide: HTTP_INTERCEPTORS, useClass: AuthRefreshInterceptor, multi: true }
			]
		});
		http = TestBed.inject(HttpClient);
		backend = TestBed.inject(HttpTestingController);
	});

	afterEach(() => backend.verify());

	/** One API request answered 401, and the refresh that follows it failing. */
	async function failWithStaleSession(): Promise<void> {
		const settled = new Promise<void>((resolve) => http.get('/api/user/me').subscribe({ error: () => resolve() }));

		backend.expectOne('/api/user/me').flush({}, { status: 401, statusText: 'Unauthorized' });
		await settled;
	}

	it('sends the user to the sign-in page with the page they were on', async () => {
		await failWithStaleSession();

		expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], {
			queryParams: { returnUrl: '/pages/dashboard' }
		});
	});

	it('does not redirect again from the sign-in page, so the URL never nests', async () => {
		router.url = `/auth/login?returnUrl=${encodeURIComponent('/pages/dashboard')}`;

		await failWithStaleSession();

		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('does not start a second redirect while one to the sign-in page is under way', async () => {
		router.url = '/';
		router.getCurrentNavigation.mockReturnValue({
			finalUrl: `/auth/login?returnUrl=${encodeURIComponent('/pages/dashboard')}`
		});

		await failWithStaleSession();

		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('returns to the page the first navigation was heading for, not to the empty start URL', async () => {
		router.url = '/';
		router.getCurrentNavigation.mockReturnValue({ extractedUrl: '/pages/time-tracking' });

		await failWithStaleSession();

		expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], {
			queryParams: { returnUrl: '/pages/time-tracking' }
		});
	});

	it('states no return URL when there is no page to come back to', async () => {
		router.url = '/';

		await failWithStaleSession();

		expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], {});
	});
});

/**
 * The Gauzy window of the desktop app holds the same refresh token as the timer window, and the API replaces a refresh
 * token each time it is used: it refreshes in its turn through the main process, takes over the pair the timer got
 * instead of presenting the refresh token that pair replaced, and asks for it before giving up on a refused refresh.
 */
describe('AuthRefreshInterceptor — the Gauzy window of the desktop app', () => {
	const newer = { token: 'access-2', refreshToken: 'refresh-2' };

	let http: HttpClient;
	let backend: HttpTestingController;
	let store: { token: string | null; refresh_token: string | null };
	let authService: { refreshToken: jest.Mock };
	let router: { url: string; navigate: jest.Mock; getCurrentNavigation: jest.Mock; serializeUrl: (tree: any) => string };
	let ipcRenderer: { on: jest.Mock; invoke: jest.Mock };

	function setUp(electron: Record<string, unknown>) {
		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(withInterceptorsFromDi()),
				provideHttpClientTesting(),
				{ provide: Store, useValue: store },
				{ provide: AuthService, useValue: authService },
				{ provide: ElectronService, useValue: electron },
				{ provide: Router, useValue: router },
				{ provide: HTTP_INTERCEPTORS, useClass: AuthRefreshInterceptor, multi: true }
			]
		});
		http = TestBed.inject(HttpClient);
		backend = TestBed.inject(HttpTestingController);
	}

	/** One request answered 401, then answered with the token it is replayed with. */
	async function requestWithExpiredToken(): Promise<string | null> {
		const done = new Promise<unknown>((resolve) =>
			http.get('/api/user/me').subscribe({ next: resolve, error: () => resolve('failed') })
		);
		backend.expectOne('/api/user/me').flush({}, { status: 401, statusText: 'Unauthorized' });
		await new Promise((resolve) => setTimeout(resolve, 0));

		const replays = backend.match('/api/user/me');
		const token = replays[0]?.request.headers.get('Authorization') ?? null;
		replays.forEach((replay) => replay.flush({ id: 'user-1' }));
		await done;
		return token;
	}

	beforeEach(() => {
		store = { token: 'access-1', refresh_token: 'refresh-1' };
		authService = { refreshToken: jest.fn(async () => ({ token: 'access-3', refresh_token: 'refresh-3' })) };
		router = {
			url: '/pages/dashboard',
			navigate: jest.fn().mockResolvedValue(true),
			getCurrentNavigation: jest.fn().mockReturnValue(null),
			serializeUrl: (tree: any) => String(tree)
		};
		ipcRenderer = { on: jest.fn(), invoke: jest.fn() };
	});

	afterEach(() => backend.verify());

	it('takes over the pair the timer refreshed to instead of refreshing', async () => {
		ipcRenderer.invoke.mockImplementation(async (channel: string) =>
			channel === DesktopAuthTokenChannel.BEFORE_REFRESH ? { tokens: newer, refresh: false } : undefined
		);
		setUp({ isElectron: true, ipcRenderer });

		await expect(requestWithExpiredToken()).resolves.toBe('Bearer access-2');

		expect(authService.refreshToken).not.toHaveBeenCalled();
		expect(store).toEqual({ token: 'access-2', refresh_token: 'refresh-2' });
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('refreshes in its turn and tells the main process the pair it got', async () => {
		ipcRenderer.invoke.mockImplementation(async (channel: string) =>
			channel === DesktopAuthTokenChannel.BEFORE_REFRESH ? { tokens: null, refresh: true } : undefined
		);
		setUp({ isElectron: true, ipcRenderer });

		await expect(requestWithExpiredToken()).resolves.toBe('Bearer access-3');

		expect(authService.refreshToken).toHaveBeenCalledWith('refresh-1');
		expect(ipcRenderer.invoke).toHaveBeenCalledWith(DesktopAuthTokenChannel.AFTER_REFRESH, {
			token: 'access-3',
			refreshToken: 'refresh-3'
		});
		expect(store).toEqual({ token: 'access-3', refresh_token: 'refresh-3' });
	});

	it('asks the main process before giving up on a refused refresh, and stays signed in with the newer pair', async () => {
		authService.refreshToken.mockRejectedValue(new Error('401 Token is rotated'));
		ipcRenderer.invoke.mockImplementation(async (channel: string, request: { onlyIfNewer?: boolean }) => {
			if (channel !== DesktopAuthTokenChannel.BEFORE_REFRESH) return undefined;
			return request.onlyIfNewer ? { tokens: newer, refresh: false } : { tokens: null, refresh: true };
		});
		setUp({ isElectron: true, ipcRenderer });

		await expect(requestWithExpiredToken()).resolves.toBe('Bearer access-2');

		expect(store).toEqual({ token: 'access-2', refresh_token: 'refresh-2' });
		expect(router.navigate).not.toHaveBeenCalled();
	});

	it('ends the session as before when the main process has no newer pair either', async () => {
		authService.refreshToken.mockRejectedValue(new Error('401 Token is not active'));
		ipcRenderer.invoke.mockImplementation(async (channel: string, request: { onlyIfNewer?: boolean }) => {
			if (channel !== DesktopAuthTokenChannel.BEFORE_REFRESH) return undefined;
			return request.onlyIfNewer ? { tokens: null, refresh: false } : { tokens: null, refresh: true };
		});
		setUp({ isElectron: true, ipcRenderer });

		await expect(requestWithExpiredToken()).resolves.toBeNull();

		expect(store).toEqual({ token: null, refresh_token: null });
		expect(router.navigate).toHaveBeenCalledWith(['/auth/login'], { queryParams: { returnUrl: '/pages/dashboard' } });
	});

	it('refreshes as the web app does outside Electron, without asking the main process', async () => {
		setUp({ isElectron: false, ipcRenderer });

		await expect(requestWithExpiredToken()).resolves.toBe('Bearer access-3');

		expect(authService.refreshToken).toHaveBeenCalledWith('refresh-1');
		expect(ipcRenderer.invoke).not.toHaveBeenCalled();
		expect(ipcRenderer.on).not.toHaveBeenCalled();
	});
});
