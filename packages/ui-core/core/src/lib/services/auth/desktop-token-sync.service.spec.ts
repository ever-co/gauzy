import { TestBed } from '@angular/core/testing';
import { DesktopAuthTokenChannel } from '@gauzy/contracts';
import { Store } from '../store/store.service';
import { DesktopTokenSyncService } from './desktop-token-sync.service';
import { ElectronService } from './electron.service';

/**
 * The Gauzy window of the desktop app holds the same refresh token as the timer window, which the API replaces at each
 * refresh: it takes over the pair the timer refreshed to as soon as the main process says so. In a browser it does
 * nothing.
 */
describe('DesktopTokenSyncService', () => {
	const newer = { token: 'access-2', refreshToken: 'refresh-2' };

	let store: { token: string | null; refresh_token: string | null };
	let listeners: Record<string, () => void>;
	let ipcRenderer: { on: jest.Mock; invoke: jest.Mock };

	function create(electron: Partial<ElectronService> | null): DesktopTokenSyncService {
		TestBed.configureTestingModule({
			providers: [
				{ provide: Store, useValue: store },
				...(electron ? [{ provide: ElectronService, useValue: electron }] : [])
			]
		});
		return TestBed.inject(DesktopTokenSyncService);
	}

	/** Lets the listener's promise settle */
	const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

	beforeEach(() => {
		store = { token: 'access-1', refresh_token: 'refresh-1' };
		listeners = {};
		ipcRenderer = {
			on: jest.fn((channel: string, listener: () => void) => (listeners[channel] = listener)),
			invoke: jest.fn(async (channel: string) => (channel === DesktopAuthTokenChannel.NEWER ? newer : null))
		};
	});

	afterEach(() => TestBed.resetTestingModule());

	it('takes over the pair another window refreshed to when the main process says it changed', async () => {
		create({ isElectron: true, ipcRenderer } as never);

		listeners[DesktopAuthTokenChannel.CHANGED]();
		await flush();

		expect(ipcRenderer.invoke).toHaveBeenCalledWith(DesktopAuthTokenChannel.NEWER, { refreshToken: 'refresh-1' });
		expect(store).toEqual({ token: 'access-2', refresh_token: 'refresh-2' });
	});

	it('keeps its pair when the main process has no newer one', async () => {
		ipcRenderer.invoke.mockResolvedValue(null);
		const sync = create({ isElectron: true, ipcRenderer } as never);

		await expect(sync.adoptNewerTokens()).resolves.toBe(false);
		expect(store).toEqual({ token: 'access-1', refresh_token: 'refresh-1' });
	});

	it('does not replace a pair stored while it asked (a sign-in, an organization switch)', async () => {
		const sync = create({ isElectron: true, ipcRenderer } as never);
		ipcRenderer.invoke.mockImplementation(async () => {
			store.token = 'access-signed-in';
			store.refresh_token = 'refresh-signed-in';
			return newer;
		});

		await expect(sync.adoptNewerTokens()).resolves.toBe(false);
		expect(store).toEqual({ token: 'access-signed-in', refresh_token: 'refresh-signed-in' });
	});

	it('refreshes its own pair in its turn and stores it', async () => {
		const sync = create({ isElectron: true, ipcRenderer } as never);
		ipcRenderer.invoke.mockImplementation(async (channel: string) =>
			channel === DesktopAuthTokenChannel.BEFORE_REFRESH ? { tokens: null, refresh: true } : undefined
		);
		const refresh = jest.fn(async () => ({ token: 'access-3', refresh_token: 'refresh-3' }));

		await expect(sync.refreshStoredTokens(refresh)).resolves.toBe(true);

		expect(refresh).toHaveBeenCalledWith('refresh-1');
		expect(store).toEqual({ token: 'access-3', refresh_token: 'refresh-3' });
		expect(ipcRenderer.invoke).toHaveBeenCalledWith(DesktopAuthTokenChannel.AFTER_REFRESH, {
			token: 'access-3',
			refreshToken: 'refresh-3'
		});
	});

	it('refreshes with the newer refresh token when the access token of the newer pair has expired too', async () => {
		const sync = create({ isElectron: true, ipcRenderer } as never);
		// The main process hands a newer pair over only while its access token is good; else it gives the turn with it
		ipcRenderer.invoke.mockImplementation(async (channel: string) =>
			channel === DesktopAuthTokenChannel.BEFORE_REFRESH ? { tokens: newer, refresh: true, turn: 3 } : undefined
		);
		const refresh = jest.fn(async () => ({ token: 'access-3', refresh_token: 'refresh-3' }));

		await expect(sync.refreshStoredTokens(refresh)).resolves.toBe(true);

		expect(refresh).toHaveBeenCalledWith('refresh-2');
		expect(store).toEqual({ token: 'access-3', refresh_token: 'refresh-3' });
	});

	it('keeps the pair another request of this window stored during its refresh, and says it holds one', async () => {
		const sync = create({ isElectron: true, ipcRenderer } as never);
		ipcRenderer.invoke.mockImplementation(async (channel: string) =>
			channel === DesktopAuthTokenChannel.BEFORE_REFRESH ? { tokens: null, refresh: true } : undefined
		);
		const refresh = jest.fn(async () => {
			// The refresh after a 401 of another request lands first
			store.token = 'access-interceptor';
			store.refresh_token = 'refresh-interceptor';
			return { token: 'access-3', refresh_token: 'refresh-3' };
		});

		await expect(sync.refreshStoredTokens(refresh)).resolves.toBe(true);
		expect(store).toEqual({ token: 'access-interceptor', refresh_token: 'refresh-interceptor' });
	});

	it('says it holds no pair when the pair was cleared during its refresh', async () => {
		const sync = create({ isElectron: true, ipcRenderer } as never);
		ipcRenderer.invoke.mockImplementation(async (channel: string) =>
			channel === DesktopAuthTokenChannel.BEFORE_REFRESH ? { tokens: null, refresh: true } : undefined
		);
		const refresh = jest.fn(async () => {
			store.token = null;
			store.refresh_token = null;
			return { token: 'access-3', refresh_token: 'refresh-3' };
		});

		await expect(sync.refreshStoredTokens(refresh)).resolves.toBe(false);
		expect(store).toEqual({ token: null, refresh_token: null });
	});

	it.each([
		['outside Electron', { isElectron: false, ipcRenderer }],
		['without the ElectronService (the web app)', null]
	])('does nothing %s', async (_, electron) => {
		const sync = create(electron as never);
		const refresh = jest.fn();

		expect(sync.isEnabled).toBe(false);
		await expect(sync.adoptNewerTokens()).resolves.toBe(false);
		await expect(sync.refreshStoredTokens(refresh)).resolves.toBe(false);

		expect(ipcRenderer.on).not.toHaveBeenCalled();
		expect(ipcRenderer.invoke).not.toHaveBeenCalled();
		expect(refresh).not.toHaveBeenCalled();
		expect(store).toEqual({ token: 'access-1', refresh_token: 'refresh-1' });
	});
});
