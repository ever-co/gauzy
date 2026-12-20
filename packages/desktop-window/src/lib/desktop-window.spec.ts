/**
 * The Gauzy main window opens at the full work area, and its minimum size was set to that same size, so on macOS
 * it could never be resized down. The minimum is now a fixed size, capped to the work area on small screens.
 * Electron, the titlebar and the desktop-core window plumbing are mocked.
 */
let workAreaSize = { width: 3840, height: 2130 };
interface FakeWindow {
	options: Record<string, unknown>;
}
const createdWindows: FakeWindow[] = [];
/** The window manager's registrations and the windows' loads, in order */
const calls: string[] = [];

jest.mock(
	'electron',
	() => ({
		screen: { getPrimaryDisplay: () => ({ workAreaSize }) },
		ipcMain: { on: jest.fn() },
		BrowserWindow: jest.fn().mockImplementation((options: Record<string, unknown>) => {
			const window = {
				options,
				webContents: { send: jest.fn() },
				loadURL: jest.fn(async () => {
					calls.push('load');
				}),
				hide: jest.fn()
			};
			createdWindows.push(window);
			return window;
		})
	}),
	{ virtual: true }
);

const attachTitlebarToWindow = jest.fn();
jest.mock('custom-electron-titlebar/main', () => ({ attachTitlebarToWindow }), { virtual: true });
jest.mock('@electron/remote/main', () => ({ enable: jest.fn() }), { virtual: true });
jest.mock('./utils/desktop-window-utils', () => ({ handleCloseEvent: jest.fn() }));
jest.mock('@gauzy/desktop-core', () => ({
	WindowManager: {
		getInstance: () => ({
			register: jest.fn(() => calls.push('register')),
			overrideSystemContextMenu: jest.fn()
		})
	},
	RegisteredWindow: { MAIN: 'main' },
	store: { get: () => ({ iconPath: '/icon.png' }) }
}));

import { createGauzyWindow, getMainWindowMinimumSize } from './desktop-window';

describe('Gauzy main window minimum size', () => {
	beforeEach(() => {
		createdWindows.length = 0;
		attachTitlebarToWindow.mockClear();
		jest.spyOn(console, 'info').mockImplementation(() => undefined);
	});

	it('opens at the work area but can be resized down below it', async () => {
		workAreaSize = { width: 3840, height: 2130 };

		await createGauzyWindow(null, false, { gauzyWindow: true }, '/index.html', '/preload.js');

		expect(createdWindows[0].options).toMatchObject({ width: 3840, height: 2130, resizable: true });
		expect(attachTitlebarToWindow).toHaveBeenCalledWith(createdWindows[0], { minWidth: 1024, minHeight: 640 });
	});

	it('caps the minimum to the work area on screens smaller than it', () => {
		workAreaSize = { width: 900, height: 560 };

		expect(getMainWindowMinimumSize()).toEqual({ minWidth: 900, minHeight: 560 });
	});
});

describe('Gauzy main window registration', () => {
	it('registers the window before it loads: the page refreshes its token while loading, shared with registered windows only', async () => {
		jest.spyOn(console, 'info').mockImplementation(() => undefined);
		calls.length = 0;

		await createGauzyWindow(null, false, { gauzyWindow: true }, '/index.html');

		expect(calls).toEqual(['register', 'load']);
	});
});
