import { HttpErrorResponse } from '@angular/common/http';
import { IAuthResponse } from '@gauzy/contracts';
import { NbAuthResult } from '@nebular/auth';
import { firstValueFrom, of, Subject, throwError } from 'rxjs';
import { AuthStrategy } from './auth-strategy.service';

/**
 * An organization switch replaces the tokens, and the API replaces the refresh token held before. A token refresh
 * (proactive, or after a 401) for the organization left must neither overwrite the new organization's tokens nor, when
 * the API refuses the replaced refresh token, end the session: refreshes and the credentials part of a switch never
 * overlap (`replaceCredentials`), and an answer overtaken by stored credentials is dropped.
 */
describe('AuthStrategy token refresh and credential replacement', () => {
	/** A JWT `isValidToken` accepts: three parts, an `exp` an hour ahead. */
	const jwt = (subject: string): string =>
		[
			btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
			btoa(JSON.stringify({ sub: subject, exp: Math.floor(Date.now() / 1000) + 3600 })),
			'signature'
		].join('.');

	const refreshed = (subject: string) => ({ token: jwt(subject), refresh_token: `refresh-${subject}` });

	/**
	 * A JWT as the API signs it: base64url, whose payload here holds `-` or `_` (as a user-agent claim can), which
	 * `atob` alone refuses.
	 */
	const base64urlJwt = (subject: string): string => {
		const base64url = (value: object) =>
			btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
		const payload = base64url({
			sub: subject,
			userAgent: 'Desktop/1.0 (x>y) ???>>>',
			exp: Math.floor(Date.now() / 1000) + 3600
		});
		expect(payload).toMatch(/[-_]/);
		return [base64url({ alg: 'HS256', typ: 'JWT' }), payload, 'signature'].join('.');
	};

	const switchResponse = (organizationId: string): IAuthResponse =>
		({
			token: jwt(organizationId),
			refresh_token: `refresh-${organizationId}`,
			user: {
				id: 'user-1',
				tenantId: 'tenant-1',
				employee: { id: `employee-${organizationId}`, organizationId }
			}
		}) as IAuthResponse;

	/** Let pending promise continuations run. */
	const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

	let authService: { refreshToken: jest.Mock };
	let store: Record<string, unknown>;
	let strategy: AuthStrategy;

	beforeEach(() => {
		authService = { refreshToken: jest.fn() };
		store = { token: jwt('org-a'), refreshToken: 'refresh-org-a', organizationId: 'org-a' };
		strategy = new AuthStrategy(authService as any, store as any, { isElectron: false } as any);
		jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it('holds a refresh asked for during a switch, then refreshes with the refresh token the switch left', async () => {
		let finishSwitch: () => void = () => undefined;
		const switching = strategy.replaceCredentials(() => new Promise<void>((resolve) => (finishSwitch = resolve)));
		await flush();

		authService.refreshToken.mockReturnValue(of(refreshed('org-b-2')));
		const refresh = firstValueFrom(strategy.refreshToken());
		await flush();
		expect(authService.refreshToken).not.toHaveBeenCalled();

		// The switch stores organization B's tokens, then ends.
		strategy.storeAuthenticationData(switchResponse('org-b'));
		finishSwitch();
		await switching;

		const result: NbAuthResult = await refresh;
		expect(authService.refreshToken).toHaveBeenCalledWith('refresh-org-b');
		expect(result.isSuccess()).toBe(true);
		expect(store.refreshToken).toBe('refresh-org-b-2');
	});

	it('starts a switch only once the refresh under way has landed', async () => {
		const response$ = new Subject<{ token: string; refresh_token: string }>();
		authService.refreshToken.mockReturnValue(response$);
		const refresh = firstValueFrom(strategy.refreshToken());

		const operation = jest.fn(async () => store.refreshToken);
		const switching = strategy.replaceCredentials(operation);
		await flush();
		expect(operation).not.toHaveBeenCalled();

		response$.next(refreshed('org-a-2'));
		response$.complete();

		await expect(refresh).resolves.toBeInstanceOf(NbAuthResult);
		// The switch runs with the refreshed credentials.
		await expect(switching).resolves.toBe('refresh-org-a-2');
		expect(operation).toHaveBeenCalledTimes(1);
	});

	it('drops a refresh answer that lands after other credentials were stored', async () => {
		const response$ = new Subject<{ token: string; refresh_token: string }>();
		authService.refreshToken.mockReturnValue(response$);
		const refresh = firstValueFrom(strategy.refreshToken());

		strategy.storeAuthenticationData(switchResponse('org-b'));
		const organizationBToken = store.token;

		response$.next(refreshed('org-a-2'));
		response$.complete();

		const result: NbAuthResult = await refresh;
		// Organization B's tokens stay; the caller goes on with them (a retried request carries the stored token).
		expect(result.isSuccess()).toBe(true);
		expect(store.token).toBe(organizationBToken);
		expect(store.refreshToken).toBe('refresh-org-b');
	});

	it('does not report the refusal of a replaced refresh token as a failed refresh', async () => {
		const response$ = new Subject<{ token: string; refresh_token: string }>();
		authService.refreshToken.mockReturnValue(response$);
		const refresh = firstValueFrom(strategy.refreshToken());

		strategy.storeAuthenticationData(switchResponse('org-b'));
		response$.error(new HttpErrorResponse({ status: 401 }));

		const result: NbAuthResult = await refresh;
		expect(result.isSuccess()).toBe(true);
		expect(store.refreshToken).toBe('refresh-org-b');
	});

	it('keeps the refresh token the Gauzy window hands over as `refreshToken`', () => {
		const { refresh_token, ...handover } = switchResponse('org-b');

		strategy.storeAuthenticationData({ ...handover, refreshToken: refresh_token } as IAuthResponse);

		expect(store.refreshToken).toBe('refresh-org-b');
		expect(store.token).toBe(handover.token);
	});

	it('still reports a refused refresh when the credentials stayed the same', async () => {
		authService.refreshToken.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 401 })));

		const result: NbAuthResult = await firstValueFrom(strategy.refreshToken());

		expect(result.isSuccess()).toBe(false);
		expect(store.refreshToken).toBe('refresh-org-a');
	});

	describe('the expiry of an access token', () => {
		const tokenExpiring = (exp: unknown) =>
			[btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), btoa(JSON.stringify({ sub: 'user-1', exp })), 's'].join('.');

		it('is kept when it has passed already (a token handed over late), so the refresh runs at the next check', () => {
			const exp = Math.floor(Date.now() / 1000) - 120;

			strategy.setTokenExpiry(tokenExpiring(exp));

			expect(store.tokenExpiresAt).toBe(exp * 1000);
		});

		it('is read from the token when it lies ahead', () => {
			const exp = Math.floor(Date.now() / 1000) + 3600;

			strategy.setTokenExpiry(tokenExpiring(exp));

			expect(store.tokenExpiresAt).toBe(exp * 1000);
		});

		it.each([
			['a token without an expiry', () => tokenExpiring(undefined)],
			['an expiry that is not a number', () => tokenExpiring('soon')],
			['what is not a JWT', () => 'not-a-jwt']
		])('defaults to an hour ahead for %s', (_, token) => {
			const before = Date.now();

			strategy.setTokenExpiry(token());

			expect(store.tokenExpiresAt).toBeGreaterThanOrEqual(before + 60 * 60 * 1000);
			expect(store.tokenExpiresAt).toBeLessThanOrEqual(Date.now() + 60 * 60 * 1000);
		});
	});

	it('stores a refreshed access token whose payload is base64url', async () => {
		const token = base64urlJwt('org-a-2');
		authService.refreshToken.mockReturnValue(of({ token, refresh_token: 'refresh-org-a-2' }));

		const result: NbAuthResult = await firstValueFrom(strategy.refreshToken());

		expect(result.isSuccess()).toBe(true);
		expect(store.token).toBe(token);
		expect(store.refreshToken).toBe('refresh-org-a-2');
	});

	/**
	 * The timer window holds the same refresh token as the Gauzy window, and the API replaces it at each refresh: the
	 * windows refresh one at a time through the main process, and a window takes over the pair another one got.
	 */
	describe('in the desktop app', () => {
		const newer = () => ({ token: jwt('org-a-2'), refreshToken: 'refresh-org-a-2' });

		let listeners: Record<string, () => void>;
		let ipcRenderer: { on: jest.Mock; invoke: jest.Mock };

		/** The main process answers BEFORE_REFRESH with `turn`, or `retry` when asked after a failed refresh. */
		const mainAnswers = (turn: unknown, retry: unknown = { tokens: null, refresh: false }, kept: unknown = null) =>
			ipcRenderer.invoke.mockImplementation(async (channel: string, request: { onlyIfNewer?: boolean }) => {
				switch (channel) {
					case 'AUTH_TOKENS_BEFORE_REFRESH':
						return request?.onlyIfNewer ? retry : turn;
					case 'AUTH_TOKENS_NEWER':
						return kept;
					default:
						return undefined;
				}
			});

		beforeEach(() => {
			listeners = {};
			ipcRenderer = {
				on: jest.fn((channel: string, listener: () => void) => (listeners[channel] = listener)),
				invoke: jest.fn()
			};
			strategy = new AuthStrategy(authService as any, store as any, { isElectron: true, ipcRenderer } as any);
		});

		it('takes over the pair the Gauzy window refreshed to as soon as the main process says it changed', async () => {
			const pair = newer();
			mainAnswers(null, null, pair);

			listeners['AUTH_TOKENS_CHANGED']();
			await flush();

			expect(ipcRenderer.invoke).toHaveBeenCalledWith('AUTH_TOKENS_NEWER', { refreshToken: 'refresh-org-a' });
			expect(store.token).toBe(pair.token);
			expect(store.refreshToken).toBe('refresh-org-a-2');
			expect(store.tokenExpiresAt).toEqual(expect.any(Number));
			expect(authService.refreshToken).not.toHaveBeenCalled();
		});

		it('takes over a pair whose access token payload is base64url', async () => {
			const token = base64urlJwt('org-a-2');
			mainAnswers(null, null, { token, refreshToken: 'refresh-org-a-2' });

			await expect(strategy.adoptNewerDesktopTokens()).resolves.toBe(true);
			expect(store.token).toBe(token);
			expect(store.refreshToken).toBe('refresh-org-a-2');
		});

		it('keeps its pair when the main process hands over something that is not a token', async () => {
			mainAnswers(null, null, { token: 'not-a-jwt', refreshToken: 'refresh-x' });

			await expect(strategy.adoptNewerDesktopTokens()).resolves.toBe(false);
			expect(store.refreshToken).toBe('refresh-org-a');
		});

		it('takes over the pair another window refreshed to, without refreshing', async () => {
			const pair = newer();
			mainAnswers({ tokens: pair, refresh: false });

			const result: NbAuthResult = await firstValueFrom(strategy.refreshToken());

			expect(result.isSuccess()).toBe(true);
			expect(authService.refreshToken).not.toHaveBeenCalled();
			expect(store.token).toBe(pair.token);
			expect(store.refreshToken).toBe('refresh-org-a-2');
		});

		it('refreshes in its turn and tells the main process the pair it got', async () => {
			mainAnswers({ tokens: null, refresh: true });
			const answer = refreshed('org-a-3');
			authService.refreshToken.mockReturnValue(of(answer));

			const result: NbAuthResult = await firstValueFrom(strategy.refreshToken());

			expect(result.isSuccess()).toBe(true);
			expect(authService.refreshToken).toHaveBeenCalledWith('refresh-org-a');
			expect(ipcRenderer.invoke).toHaveBeenCalledWith('AUTH_TOKENS_AFTER_REFRESH', {
				token: answer.token,
				refreshToken: 'refresh-org-a-3'
			});
			expect(store.refreshToken).toBe('refresh-org-a-3');
		});

		it('asks the main process before reporting a refused refresh, and takes over the newer pair', async () => {
			const pair = newer();
			mainAnswers({ tokens: null, refresh: true }, { tokens: pair, refresh: false });
			authService.refreshToken.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 401 })));

			const result: NbAuthResult = await firstValueFrom(strategy.refreshToken());

			expect(result.isSuccess()).toBe(true);
			expect(store.refreshToken).toBe('refresh-org-a-2');
			expect(ipcRenderer.invoke).toHaveBeenCalledWith('AUTH_TOKENS_BEFORE_REFRESH', {
				refreshToken: 'refresh-org-a',
				onlyIfNewer: true
			});
		});

		it('reports a refused refresh as before when the main process has no newer pair', async () => {
			mainAnswers({ tokens: null, refresh: true });
			authService.refreshToken.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 401 })));

			const result: NbAuthResult = await firstValueFrom(strategy.refreshToken());

			expect(result.isSuccess()).toBe(false);
			expect(store.refreshToken).toBe('refresh-org-a');
		});

		it('refreshes as before when the main process does not take part', async () => {
			ipcRenderer.invoke.mockRejectedValue(new Error("No handler registered for 'AUTH_TOKENS_BEFORE_REFRESH'"));
			authService.refreshToken.mockReturnValue(of(refreshed('org-a-3')));

			const result: NbAuthResult = await firstValueFrom(strategy.refreshToken());

			expect(result.isSuccess()).toBe(true);
			expect(store.refreshToken).toBe('refresh-org-a-3');
		});

		it('asks nothing outside the desktop app', async () => {
			strategy = new AuthStrategy(authService as any, store as any, { isElectron: false, ipcRenderer } as any);
			authService.refreshToken.mockReturnValue(of(refreshed('org-a-3')));

			await firstValueFrom(strategy.refreshToken());

			expect(ipcRenderer.on).toHaveBeenCalledTimes(1); // the desktop strategy built in beforeEach only
			expect(ipcRenderer.invoke).not.toHaveBeenCalled();
		});
	});
});
