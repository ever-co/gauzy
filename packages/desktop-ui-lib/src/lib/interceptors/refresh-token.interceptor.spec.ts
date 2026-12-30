import { HttpContext, HttpErrorResponse, HttpHandler, HttpRequest } from '@angular/common/http';
import { Injector, runInInjectionContext } from '@angular/core';
import { BehaviorSubject, firstValueFrom, of, throwError } from 'rxjs';
import { SessionExpiredHandler, TokenRefreshHandler } from '../auth';
import { ElectronService } from '../electron/services';
import { Store } from '../services';
import { RefreshTokenInterceptor } from './refresh-token.interceptor';
import { SKIP_TOKEN_REFRESH } from './skip-token-refresh.token';

/**
 * A refused organization switch answers 401 although the session is fine. Refreshing and retrying it would be refused
 * again, and `TokenRefreshExecutor` would take that for an expired session and log the user out, so a request marked
 * with `SKIP_TOKEN_REFRESH` gets its 401 back untouched.
 */
describe('RefreshTokenInterceptor', () => {
	const unauthorized = new HttpErrorResponse({ status: 401, statusText: 'Unauthorized' });

	let tokenRefreshHandler: { handle: jest.Mock };
	let sessionExpiredHandler: { execute: jest.Mock };
	let next: HttpHandler;
	let interceptor: RefreshTokenInterceptor;

	beforeEach(() => {
		tokenRefreshHandler = { handle: jest.fn().mockReturnValue(of({})) };
		sessionExpiredHandler = { execute: jest.fn().mockReturnValue(of(undefined)) };
		next = { handle: jest.fn(() => throwError(() => unauthorized)) } as unknown as HttpHandler;

		const injector = Injector.create({
			providers: [
				{
					provide: Store,
					useValue: { isOffline$: new BehaviorSubject(false), isAuthenticated$: new BehaviorSubject(true) }
				},
				{ provide: TokenRefreshHandler, useValue: tokenRefreshHandler },
				{ provide: SessionExpiredHandler, useValue: sessionExpiredHandler }
			]
		});
		interceptor = runInInjectionContext(injector, () => new RefreshTokenInterceptor());
	});

	it('hands the 401 of a request marked SKIP_TOKEN_REFRESH straight back: no refresh, retry or logout', async () => {
		const request = new HttpRequest(
			'POST',
			'/api/auth/switch-organization',
			{ organizationId: 'org-b' },
			{ context: new HttpContext().set(SKIP_TOKEN_REFRESH, true) }
		);

		await expect(firstValueFrom(interceptor.intercept(request, next))).rejects.toBe(unauthorized);

		expect(next.handle).toHaveBeenCalledTimes(1);
		expect(tokenRefreshHandler.handle).not.toHaveBeenCalled();
		expect(sessionExpiredHandler.execute).not.toHaveBeenCalled();
	});

	it('still refreshes the token for the 401 of an unmarked request', async () => {
		const request = new HttpRequest('GET', '/api/timesheet/timer/status');

		await firstValueFrom(interceptor.intercept(request, next));

		expect(tokenRefreshHandler.handle).toHaveBeenCalledWith(request, next, unauthorized);
		expect(sessionExpiredHandler.execute).not.toHaveBeenCalled();
	});
});

/**
 * A refused refresh used to log out at once. In the desktop app the Gauzy window may have replaced the refresh token
 * presented (both windows hold the same one): the refresh then takes over its newer pair, and logging out here would
 * revoke that pair too, so the interceptor first asks the main process whether there is one.
 */
describe('RefreshTokenInterceptor — a refused refresh in the desktop app', () => {
	const unauthorized = new HttpErrorResponse({ status: 401, statusText: 'Unauthorized' });
	const refresh = new HttpRequest('POST', '/api/auth/refresh-token', { refresh_token: 'refresh-1' });

	let sessionExpiredHandler: { execute: jest.Mock };
	let ipcRenderer: { invoke: jest.Mock };
	let next: HttpHandler;

	function create(electron: Record<string, unknown> | null): RefreshTokenInterceptor {
		const injector = Injector.create({
			providers: [
				{
					provide: Store,
					useValue: { isOffline$: new BehaviorSubject(false), isAuthenticated$: new BehaviorSubject(true) }
				},
				{ provide: TokenRefreshHandler, useValue: { handle: jest.fn() } },
				{ provide: SessionExpiredHandler, useValue: sessionExpiredHandler },
				...(electron ? [{ provide: ElectronService, useValue: electron }] : [])
			]
		});
		return runInInjectionContext(injector, () => new RefreshTokenInterceptor());
	}

	beforeEach(() => {
		sessionExpiredHandler = { execute: jest.fn().mockReturnValue(of(undefined)) };
		ipcRenderer = { invoke: jest.fn() };
		next = { handle: jest.fn(() => throwError(() => unauthorized)) } as unknown as HttpHandler;
	});

	it('does not log out when the main process holds a newer pair of the session', async () => {
		ipcRenderer.invoke.mockResolvedValue({ token: 'access-2', refreshToken: 'refresh-2' });
		const interceptor = create({ isElectron: true, ipcRenderer });

		await expect(firstValueFrom(interceptor.intercept(refresh, next))).rejects.toBe(unauthorized);

		expect(ipcRenderer.invoke).toHaveBeenCalledWith('AUTH_TOKENS_NEWER', { refreshToken: 'refresh-1' });
		expect(sessionExpiredHandler.execute).not.toHaveBeenCalled();
	});

	it('logs out as before when the main process has no newer pair', async () => {
		ipcRenderer.invoke.mockResolvedValue(null);
		const interceptor = create({ isElectron: true, ipcRenderer });

		await expect(firstValueFrom(interceptor.intercept(refresh, next))).rejects.toBe(unauthorized);

		expect(sessionExpiredHandler.execute).toHaveBeenCalledTimes(1);
	});

	it('logs out as before when the main process cannot be asked', async () => {
		ipcRenderer.invoke.mockRejectedValue(new Error("No handler registered for 'AUTH_TOKENS_NEWER'"));
		const interceptor = create({ isElectron: true, ipcRenderer });

		await expect(firstValueFrom(interceptor.intercept(refresh, next))).rejects.toBe(unauthorized);

		expect(sessionExpiredHandler.execute).toHaveBeenCalledTimes(1);
	});

	it.each([
		['another auth endpoint', new HttpRequest('POST', '/api/auth/logout', { refresh_token: 'refresh-1' }), true],
		['a window outside the desktop app', refresh, false]
	])('asks nothing for %s, and logs out as before', async (_, request, isElectron) => {
		const interceptor = create({ isElectron, ipcRenderer });

		await expect(firstValueFrom(interceptor.intercept(request, next))).rejects.toBe(unauthorized);

		expect(ipcRenderer.invoke).not.toHaveBeenCalled();
		expect(sessionExpiredHandler.execute).toHaveBeenCalledTimes(1);
	});
});
