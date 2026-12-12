/**
 * The Gauzy window hands its sign-in to the timer (`auth_success_tray_init`). The timer keeps the refresh token handed
 * over, and the expiry of the access token: the refresh service refreshes before that expiry, and with none it read
 * no expiry, so nothing refreshed until a request was refused.
 *
 * The component is built directly with stand-ins: the library entry point is mocked down to the tokens it names, as
 * loading `@gauzy/desktop-ui-lib` for real pulls every desktop feature module into a spec that uses none of them.
 */
jest.mock('@gauzy/desktop-ui-lib', () => ({
	ActivityWatchElectronService: class ActivityWatchElectronService {},
	AuthStrategy: class AuthStrategy {},
	ElectronService: class ElectronService {},
	LanguageElectronService: class LanguageElectronService {},
	Store: class Store {},
	TokenRefreshService: class TokenRefreshService {}
}));
jest.mock('./app.service', () => ({ AppService: class AppService {} }));

import { AppComponent } from './app.component';

describe('AppComponent — the sign-in the Gauzy window hands over', () => {
	let handlers: Record<string, (event: unknown, arg: unknown) => void>;
	let store: Record<string, unknown>;
	let authStrategy: { setTokenExpiry: jest.Mock };
	let tokenRefreshService: { start: jest.Mock };

	beforeEach(() => {
		handlers = {};
		const ipcRenderer = {
			on: jest.fn((channel: string, handler: (event: unknown, arg: unknown) => void) => {
				handlers[channel] = handler;
			}),
			send: jest.fn()
		};
		store = {};
		authStrategy = { setTokenExpiry: jest.fn() };
		tokenRefreshService = { start: jest.fn() };

		const component = new AppComponent(
			{ ipcRenderer } as never,
			{} as never,
			{ run: (fn: () => void) => fn() } as never,
			store as never,
			{ setupActivitiesCollection: jest.fn() } as never,
			{ initialize: jest.fn() } as never,
			tokenRefreshService as never,
			authStrategy as never
		);
		component.ngAfterViewInit();
	});

	it('keeps the pair handed over and the expiry of its access token, then refreshes before it', () => {
		handlers['auth_success_tray_init'](
			{},
			{ user: { id: 'user-1' }, userId: 'user-1', token: 'access-1', refreshToken: 'refresh-1', organizationId: 'org-1', tenantId: 'tenant-1' }
		);

		expect(store).toEqual(
			expect.objectContaining({ token: 'access-1', refreshToken: 'refresh-1', organizationId: 'org-1' })
		);
		expect(authStrategy.setTokenExpiry).toHaveBeenCalledWith('access-1');
		expect(tokenRefreshService.start).toHaveBeenCalledTimes(1);
	});

	it('sets no expiry for a hand-over without an access token', () => {
		handlers['auth_success_tray_init']({}, { userId: 'user-1', organizationId: 'org-1' });

		expect(authStrategy.setTokenExpiry).not.toHaveBeenCalled();
		expect(tokenRefreshService.start).not.toHaveBeenCalled();
	});
});
