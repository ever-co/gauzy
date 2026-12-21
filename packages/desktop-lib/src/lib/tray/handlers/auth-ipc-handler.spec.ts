/**
 * The Gauzy window hands its stored sign-in to the timer each time it starts. When the timer has refreshed that pair
 * since, the API no longer accepts the refresh token handed over: the newer pair is handed over instead, and the Gauzy
 * window is told to take it over.
 */
const listeners = new Map<string, (...args: any[]) => any>();
const handlers = new Map<string, (...args: any[]) => any>();
jest.mock(
	'electron',
	() => ({
		ipcMain: {
			on: (channel: string, listener: (...args: any[]) => any) => listeners.set(channel, listener),
			handle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler),
			removeHandler: (channel: string) => handlers.delete(channel),
			removeAllListeners: (channel: string) => listeners.delete(channel)
		},
		Menu: { getApplicationMenu: () => null }
	}),
	{ virtual: true }
);
jest.mock('@gauzy/desktop-core', () => ({ RegisteredWindow: { TIMER: 'timer' } }));
jest.mock('../../app-window-manager', () => ({ AppWindowManager: { getInstance: () => ({}) } }));
// Given as a stand-in below: its module would load the offline database
jest.mock('../auth/authentication-handler', () => ({ AuthenticationHandler: class AuthenticationHandler {} }));

import { DesktopAuthTokenChannel } from '@gauzy/contracts';
import { AuthIPCHandler } from './auth-ipc-handler';

const jwt = (claims: Record<string, unknown>) =>
	[
		Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
		Buffer.from(JSON.stringify(claims)).toString('base64url'),
		'signature'
	].join('.');
const now = () => Math.floor(Date.now() / 1000);
const pair = (age: number, sessionId = 'session-1') => {
	const claims = { id: 'user-1', tenantId: 'tenant-1', organizationId: 'org-1', sessionId, iat: now() - age };
	return { token: jwt({ ...claims, exp: now() + 3600, kind: 'access' }), refreshToken: jwt({ ...claims, exp: now() + 86400 }) };
};

describe('AuthIPCHandler — hand-over of the Gauzy window', () => {
	let auth: Record<string, any>;
	let timer: { webContents: { id: number; send: jest.Mock; isDestroyed: () => boolean } };
	let gauzy: { id: number; send: jest.Mock };
	let authHandler: { handleAuthSuccess: jest.Mock; handleLogout: jest.Mock };
	let handler: AuthIPCHandler;
	let store: Record<string, any>;
	let windows: Record<string, any>;

	beforeEach(() => {
		listeners.clear();
		handlers.clear();
		const kept = pair(60);
		auth = { userId: 'user-1', ...kept, isLogout: false };
		timer = { webContents: { id: 1, send: jest.fn(), isDestroyed: () => false } };
		gauzy = { id: 2, send: jest.fn() };
		authHandler = { handleAuthSuccess: jest.fn(async () => undefined), handleLogout: jest.fn() };
		store = {
			get: jest.fn((key: string) => (key === 'auth' ? auth : undefined)),
			set: jest.fn(),
			getStore: jest.fn(() => ({ timeTrackerWindow: true, gauzyWindow: true })),
			updateConfigProject: jest.fn(),
			updateAuthSetting: jest.fn()
		};
		windows = {
			getOne: () => timer,
			webContents: (window: typeof timer) => window.webContents,
			show: jest.fn(),
			hide: jest.fn(),
			getAllWebContents: () => [timer.webContents, gauzy]
		};
		handler = new AuthIPCHandler(windows as any, store as any, authHandler as any);
		handler.setupHandlers();
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		handler.removeHandlers();
		jest.restoreAllMocks();
	});

	const handOver = async (arg: Record<string, unknown>) => {
		await listeners.get('auth_success')({ sender: gauzy }, arg);
	};

	it('hands the timer the newer pair the timer refreshed to, not the older one the Gauzy window stored', async () => {
		const stored = pair(600);
		const newer = { token: auth.token, refreshToken: auth.refreshToken };

		await handOver({ userId: 'user-1', employeeId: 'employee-1', ...stored });

		expect(authHandler.handleAuthSuccess).toHaveBeenCalledWith(
			expect.objectContaining({ employeeId: 'employee-1', ...newer }),
			undefined
		);
		expect(timer.webContents.send).toHaveBeenCalledWith(
			'auth_success_tray_init',
			expect.objectContaining(newer)
		);
		expect(timer.webContents.send).toHaveBeenCalledWith('gauzy_auth_success', expect.objectContaining(newer));
		expect(gauzy.send).toHaveBeenCalledWith(DesktopAuthTokenChannel.CHANGED);
	});

	it('hands a new sign-in over as it is', async () => {
		const signIn = pair(0, 'session-2');

		await handOver({ userId: 'user-1', employeeId: 'employee-1', ...signIn });

		expect(authHandler.handleAuthSuccess).toHaveBeenCalledWith(expect.objectContaining(signIn), undefined);
		expect(timer.webContents.send).toHaveBeenCalledWith('auth_success_tray_init', expect.objectContaining(signIn));
		expect(gauzy.send).not.toHaveBeenCalledWith(DesktopAuthTokenChannel.CHANGED);
	});

	it('hands the pair over as it is after a logout', async () => {
		auth.isLogout = true;
		const stored = pair(600);

		await handOver({ userId: 'user-1', employeeId: 'employee-1', ...stored });

		expect(authHandler.handleAuthSuccess).toHaveBeenCalledWith(expect.objectContaining(stored), undefined);
	});

	it('registers and removes the token channels with its own', () => {
		expect([...handlers.keys()]).toEqual(
			expect.arrayContaining([
				DesktopAuthTokenChannel.BEFORE_REFRESH,
				DesktopAuthTokenChannel.AFTER_REFRESH,
				DesktopAuthTokenChannel.NEWER
			])
		);

		handler.removeHandlers();

		expect(handlers.size).toBe(0);
	});

	it('leaves the app’s token sync as it is: set up before the windows load, it outlives each tray', async () => {
		handler.removeHandlers();
		const appTokenSync = {
			setupHandlers: jest.fn(),
			removeHandlers: jest.fn(),
			upgradeHandover: jest.fn(() => null)
		};
		handler = new AuthIPCHandler(windows as any, store as any, authHandler as any, appTokenSync as any);
		handler.setupHandlers();
		await handOver({ userId: 'user-1', employeeId: 'employee-1', ...pair(600) });
		handler.removeHandlers();

		expect(appTokenSync.upgradeHandover).toHaveBeenCalled();
		expect(appTokenSync.setupHandlers).not.toHaveBeenCalled();
		expect(appTokenSync.removeHandlers).not.toHaveBeenCalled();
	});
});
