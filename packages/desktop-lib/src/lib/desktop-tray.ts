import { ITrayIconConfig, TrayIconImpl } from './tray';
import {
	ConfigStoreAdapter,
	TranslationServiceAdapter,
	UserRepositoryAdapter,
	WindowServiceAdapter
} from './tray/adapters/adapters';
import { AuthTokenSync } from './tray/handlers/auth-token-sync';

/**
 * Sets up the token sync of the app's windows ({@link AuthTokenSync}), once. Call it before the first window loads: a
 * window that starts with a stored sign-in refreshes an expired access token at once, before the tray exists, and
 * without the sync two windows refresh the same refresh token and the app signs out. The tray takes the same one over.
 */
export function setupDesktopAuthTokenSync(): AuthTokenSync {
	return AuthTokenSync.setupForApp(new ConfigStoreAdapter(), new WindowServiceAdapter());
}

export class TrayIconFactory {
	static create(config: any, windowPath: any, iconPath: string): TrayIconImpl {
		const trayConfig: ITrayIconConfig = {
			iconPath,
			windowPath,
			config
		};

		const dependencies = {
			userRepository: new UserRepositoryAdapter(),
			windowService: new WindowServiceAdapter(),
			configStore: new ConfigStoreAdapter(),
			translationService: new TranslationServiceAdapter(),
			tokenSync: setupDesktopAuthTokenSync()
		};

		const trayIcon = new TrayIconImpl(trayConfig, dependencies);

		trayIcon.initialize();

		return trayIcon;
	}
}
