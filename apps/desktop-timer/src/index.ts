// Adapted from https://github.com/maximegris/angular-electron/blob/master/main.ts
import { app, BrowserWindow, dialog, ipcMain, Menu, MenuItemConstructorOptions, nativeTheme } from 'electron';
import { environment } from './environments/environment';
import { logger as log, store, IConfig } from '@gauzy/desktop-core';

// Set the app name first — app.getPath('userData') derives its path from
// app.getName(), so this must happen before any getPath() call.
Object.assign(process.env, environment);
if (process.env.NAME) {
	app.setName(process.env.NAME);
}

// app.disableHardwareAcceleration() must be called before app.ready.
// app.setName() above ensures app.getPath('userData') resolves correctly,
// and electron-store is purely synchronous file I/O — no IPC, no sandbox risk.
if (process.platform === 'win32') {
	try {
		const configs = store.get('configs') as IConfig | undefined;
		if (configs?.hardwareAccelerationDisabled) {
			app.disableHardwareAcceleration();
		}
	} catch (error) {
		console.error(`Error reading hardware acceleration setting: ${error}`);
	}

}
// Assign environment variables (already done above — guard against double-assign)
// Import logging for electron and override default console logging
import * as remoteMain from '@electron/remote/main';
import * as Sentry from '@sentry/electron/main';
import { setupTitlebar } from 'custom-electron-titlebar/main';
import * as path from 'node:path';
import { initSentry } from './sentry';

require('module').globalPaths.push(path.join(__dirname, 'node_modules'));


// Initialize logging
log.setup();

// Add node modules path
log.info('Desktop Timer Node Modules Path', path.join(__dirname, 'node_modules'));

// Initialize Sentry
initSentry();

remoteMain.initialize();

import { DesktopSetupConfig } from '@gauzy/contracts';
import {
	AppError,
	AppMenu,
	AppWindowManager,
	DesktopDialog,
	DesktopThemeListener,
	DesktopUpdater,
	DialogErrorHandler,
	DialogStopTimerExitConfirmation,
	ErrorEventManager,
	ErrorReport,
	ErrorReportRepository,
	InstallPluginHandler,
	ipcMainHandler,
	ipcTimer,
	LocalStore,
	ProtocolRouter,
	ProviderFactory,
	removeMainListener,
	removeTimerListener,
	setupAkitaStorageHandler,
	setupDesktopAuthTokenSync,
	TranslateLoader,
	TranslateService,
	TrayIconFactory,
	UIError,
	handleDesktopStartup,
	DesktopOfflineModeHandler
} from '@gauzy/desktop-lib';
import {
	AlwaysOn,
	createSettingsWindow,
	createTimeTrackerWindow,
	ScreenCaptureNotification,
	installNavigationGuard,
	installProviderSignIn,
	openInBrowser,
	setLaunchPathAndLoad,
	SplashScreen
} from '@gauzy/desktop-window';
import { fork } from 'child_process';
import { autoUpdater } from 'electron-updater';
import { Knex } from 'knex';

// the folder where all app data will be stored (e.g. sqlite DB, settings, cache, etc)
// C:\Users\USERNAME\AppData\Roaming\gauzy-desktop-timer

// Deferred until app.ready — app.getPath('userData'), native DB modules (better-sqlite3),
// and DesktopUpdater ipcMain registration must not run before Electron is fully initialized.
let provider: ProviderFactory;
let knex: Knex;
let updater: DesktopUpdater;
let report: ErrorReport;

const exeName = path.basename(process.execPath);

const args = process.argv.slice(1);
const serverGauzy = null;
const eventErrorManager = ErrorEventManager.instance;
args.some((val) => val === '--serve');

ipcMain.handle('PREFERRED_THEME', () => {
	const setting = LocalStore.getStore('appSetting');
	return !setting ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : setting.theme;
});
let appWindowManager: AppWindowManager;
let notificationWindow = null;
let gauzyWindow: BrowserWindow = null;
let setupWindow: BrowserWindow = null;
let timeTrackerWindow: BrowserWindow = null;
let settingsWindow: BrowserWindow = null;
let updaterWindow: BrowserWindow = null;
let imageView: BrowserWindow = null;
let tray = null;
let isAlreadyRun = false;
let onWaitingServer = false;
let dialogErr = false;
let willQuit = true;
let serverDesktop = null;
let splashScreen: SplashScreen = null;
let alwaysOn: AlwaysOn = null;

setupTitlebar();

ipcMain.removeAllListeners('window-set-minimumSize');

console.log('Time Tracker UI Render Path:', path.join(__dirname, './index.html'));

const pathWindow = {
	timeTrackerUi: path.join(__dirname, './index.html'),
	preloadPath: path.join(__dirname, 'preload.js')
};

LocalStore.setFilePath({
	iconPath: path.join(__dirname, 'assets', 'icons', 'menu', 'icon.png')
});

// Register custom protocol for deep linking
const appProtocol = process.env.PROTOCOL || 'gauzy-timer';
if (process.defaultApp) {
	if (process.argv.length >= 2) {
		app.setAsDefaultProtocolClient(appProtocol, process.execPath, [path.resolve(process.argv[1])]);
	}
} else {
	app.setAsDefaultProtocolClient(appProtocol);
}

// Deep-link protocol router — registered with all supported action handlers.
const protocolRouter = ProtocolRouter.getInstance();

// Instance detection
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
	app.quit();
} else {
	app.on('second-instance', (event, commandLine, workingDirectory) => {
		console.log('Another instance is already running...');

		// Handle deep link from second instance
		const url = commandLine.find((arg) => arg.startsWith(`${appProtocol}://`));
		if (url) {
			console.log('Deep link received from second instance:', url);
			protocolRouter.route(url);
		}

		// if someone tried to run a second instance, we should focus our window
		if (gauzyWindow) {
			if (gauzyWindow.isMinimized()) gauzyWindow.restore();
			gauzyWindow.focus();
			if (!url) {
				dialog.showMessageBoxSync(gauzyWindow, {
					type: 'warning',
					title: process.env.DESCRIPTION,
					message: 'You already have a running instance'
				});
			}
		}
	});

	// Handle deep links on macOS
	app.on('open-url', (event, url) => {
		event.preventDefault();
		console.log('Deep link received (macOS):', url);
		protocolRouter.route(url);
	});
}

// Configure the protocol router with all supported deep-link action handlers.
// Adding a new action requires only a new IProtocolHandler implementation;
protocolRouter.register(new InstallPluginHandler(pathWindow.timeTrackerUi));

/* Load translations */
TranslateLoader.load(__dirname + '/assets/i18n/');
/* Setting the app user model id for the app. */
if (process.platform === 'win32') {
	app.setAppUserModelId(process.env.APP_ID);
}

/* Set unlimited listeners */
ipcMain.setMaxListeners(0);
/* Remove handler if exist */
ipcMain.removeHandler('PREFERRED_LANGUAGE');

// setup logger to catch all unhandled errors and submit as bug reports to our repo
log.catchErrors({
	showDialog: false,
	onError({ error, versions, createIssue: submitIssue }) {
		// Set user information, as well as tags and further extras
		const scope = new Sentry.Scope();
		scope.setExtra('Version', versions.app);
		scope.setTag('OS', versions.os);
		// Capture exceptions, messages
		Sentry.captureMessage(error.message);
		Sentry.captureException(new Error(error.stack), scope);
		const dialog = new DialogErrorHandler(error.message);
		dialog.options.detail = error.stack;
		dialog.show().then((result) => {
			if (result.response === 1) {
				submitIssue(`https://github.com/${process.env.REPO_OWNER}/${process.env.REPO_NAME}/issues/new`, {
					title: `Automatic error report for Desktop Timer App ${versions.app}`,
					body: 'Error:\n```' + error.stack + '\n```\n' + `OS: ${versions.os}`
				});
				return;
			}

			if (result.response === 2) {
				app.quit();
				return;
			}
			return;
		});
	}
});

process.on('uncaughtException', (error) => {
	throw new AppError('MAINUNEXCEPTION', error.message);
});

eventErrorManager.onSendReport(async (message) => {
	if (!timeTrackerWindow) return;
	timeTrackerWindow.focus();
	const dialog = new DialogErrorHandler(message, timeTrackerWindow);
	dialog.options.buttons.shift();
	const button = await dialog.show();
	switch (button.response) {
		case 0:
			report.description = message;
			await report.submit();
			app.exit(0);
			break;
		default:
			app.exit(0);
			break;
	}
});

eventErrorManager.onShowError(async (message) => {
	if (!timeTrackerWindow) return;
	timeTrackerWindow.focus();
	const dialog = new DialogErrorHandler(message, timeTrackerWindow);
	dialog.options.buttons.splice(1, 1);
	const button = await dialog.show();
	switch (button.response) {
		case 1:
			app.exit(0);
			break;
		default:
			// 👀
			break;
	}
});

function initializeAppManager() {
	appWindowManager = AppWindowManager.getInstance();
	appWindowManager.preloadPath = pathWindow.preloadPath;
}

function setGlobalVariable(configs: { isLocalServer?: boolean; serverUrl?: string; port?: string }) {
	global.variableGlobal = {
		API_BASE_URL: getApiBaseUrl(configs || {}),
		IS_INTEGRATED_DESKTOP: configs?.isLocalServer
	};
}

function updateApplicationConfig(setupConfig: DesktopSetupConfig) {
	try {
		const project = LocalStore.getStore('project') || {};
		// Ensure that project.aw exists before spreading it
		if (!project.aw) {
			project.aw = {};
		}

		// Update the aw object
		const aw = {
			...project.aw,
			host: setupConfig.awHost
		};

		// Update the project
		LocalStore.updateConfigProject({ aw });

		// Update the setting
		LocalStore.updateConfigSetting({
			...setupConfig,
			port: setupConfig.port ? Number(setupConfig.port) : undefined,
			isSetup: true
		});
	} catch (error) {
		throw new AppError('MAINSTRSERVER', error);
	}
}

async function startServer(setupConfig: DesktopSetupConfig, restart = false) {
	updateApplicationConfig(setupConfig);
	/* create main window */
	if (setupConfig.serverConfigConnected || !setupConfig.isLocalServer) {
		setupWindow?.close();
		try {
			/* ping server before launch the ui */
			ipcMain.removeAllListeners('app_is_init');
			ipcMain.on('app_is_init', () => {
				if (!isAlreadyRun && setupConfig && !restart) {
					onWaitingServer = true;
					timeTrackerWindow.webContents.send('server_ping', {
						host: getApiBaseUrl(setupConfig)
					});
				}
			});
			if (!timeTrackerWindow) {
				timeTrackerWindow = await createTimeTrackerWindow(
					timeTrackerWindow,
					pathWindow.timeTrackerUi,
					pathWindow.preloadPath,
					false
				);
			}
			await setLaunchPathAndLoad(timeTrackerWindow, pathWindow.timeTrackerUi, '/time-tracker');
			notificationWindow = new ScreenCaptureNotification(pathWindow.timeTrackerUi);
			await notificationWindow.loadURL();
		} catch (error) {
			throw new AppError('MAINLOADURL', error);
		}
		gauzyWindow = timeTrackerWindow;
		gauzyWindow.setVisibleOnAllWorkspaces(false);
		gauzyWindow.show();
		splashScreen.close();
	}

	new AppMenu(timeTrackerWindow, settingsWindow, updaterWindow, knex, pathWindow, null, false);

	if (tray) {
		tray.destroy();
	}
	console.log('dir name:', __dirname);
	console.log('app path', app.getAppPath());
	// Create the tray icon and menu
	tray = TrayIconFactory.create(environment, pathWindow, path.join(__dirname, 'assets', 'icons', 'tray', 'icon.png'));
	// Language change
	TranslateService.onLanguageChange(
		() => new AppMenu(timeTrackerWindow, settingsWindow, updaterWindow, knex, pathWindow, null, false)
	);

	return true;
}

const getApiBaseUrl = (configs: { serverUrl?: string; port?: string }) => {
	if (configs.serverUrl) return configs.serverUrl;
	else {
		return configs.port ? `http://localhost:${configs.port}` : `http://localhost:${environment.API_DEFAULT_PORT}`;
	}
};

async function launchSplashScreen() {
	try {
		splashScreen = new SplashScreen(pathWindow.timeTrackerUi);
		splashScreen.browserWindow.on('closed', () => (splashScreen = null));
		await splashScreen.loadURL();
		splashScreen.show();
	} catch (error) {
		console.error(error);
		throw new AppError('MAINLOADSPLASH', error);
	}
}

async function setupDatabase() {
	if (['sqlite', 'better-sqlite', 'better-sqlite3'].includes(provider.dialect)) {
		try {
			const res = await knex.raw(`pragma journal_mode = WAL;`);
			console.log(res);
		} catch (error) {
			console.log('ERROR', error);
		}
	}
	try {
		await provider.createDatabase();
		await provider.migrate();
	} catch (error) {
		throw new AppError('MAINDB', error);
	}
}

function initialAppMenu() {
	const menu: MenuItemConstructorOptions[] = [
		{
			label: app.getName(),
			submenu: [
				{
					role: 'about',
					label: TranslateService.instant('MENU.ABOUT')
				},
				{ type: 'separator' },
				{ type: 'separator' },
				{
					role: 'quit',
					label: TranslateService.instant('BUTTONS.EXIT')
				}
			]
		}
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
}

async function launchWidget(settings: any) {
	const auth = store.get('auth');

	if (settings?.alwaysOn && auth?.token && !auth?.isLogout) {
		const alwaysOnWindow = await appWindowManager.initAlwaysOnWindow(pathWindow.timeTrackerUi);
		alwaysOnWindow.show();
	}
}

async function setupUpdater() {
	updater.settingWindow = appWindowManager.settingWindow;
	updater.gauzyWindow = gauzyWindow;
	appWindowManager.updater = updater;
	try {
		await updater.checkUpdate();
	} catch (error) {
		throw new UIError('400', error, 'MAINWININIT');
	}
}

function setAppVersion(configs: Partial<IConfig>) {
	if (!configs) {
		configs = {};
	}
	configs.version = app.getVersion();
	LocalStore.updateConfigSetting({
		...configs
	});
}

async function restartApp(arg?: IConfig) {
	initializeAppManager();
	if (arg) {
		LocalStore.updateConfigSetting(arg);
	}
	const configs = LocalStore.getStore('configs');
	setGlobalVariable(configs);
	/* Killing the provider. */
	await provider.kill();
	/* Creating a database if not exit. */
	await ProviderFactory.instance.createDatabase();
	/* Kill all windows */
	if (appWindowManager.alwaysOnWindow) appWindowManager.alwaysOnWindow.close();
	if (appWindowManager.settingWindow && !appWindowManager.settingWindow?.isDestroyed()) {
		appWindowManager.settingWindow?.close();
	}
	if (timeTrackerWindow && !timeTrackerWindow.isDestroyed()) {
		timeTrackerWindow.destroy();
	}
	if (serverGauzy) serverGauzy.kill();
	if (gauzyWindow && !gauzyWindow.isDestroyed()) {
		gauzyWindow.destroy();
		gauzyWindow = null;
	}
	app.relaunch({ args: process.argv.slice(1).concat(['--relaunch']) });
	app.exit(0);
}

async function checkOfflineMode(configs: IConfig) {
	try {
		if (configs?.serverUrl && configs?.serverConfigConnected) {
			const offlineModeHandler = DesktopOfflineModeHandler.instance;
			await offlineModeHandler.connectivity();
		}
	} catch (error) {
		console.error('Error checking offline mode:', error);
	}
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
// Added 5000 ms to fix the black background issue while using transparent window.
// More details at https://github.com/electron/electron/issues/15947

app.on('ready', async () => {
	initializeAppManager();

	// Initialize DB and updater here — safe after app.ready
	process.env.GAUZY_USER_PATH = app.getPath('userData');
	log.info(`GAUZY_USER_PATH: ${process.env.GAUZY_USER_PATH}`);
	log.info(`Sqlite DB path: ${process.env.GAUZY_USER_PATH}/gauzy.sqlite3`);

	provider = ProviderFactory.instance;
	knex = provider.connection;

	updater = new DesktopUpdater({
		repository: process.env.REPO_NAME,
		owner: process.env.REPO_OWNER,
		typeRelease: 'releases'
	});
	report = new ErrorReport(new ErrorReportRepository(process.env.REPO_OWNER, process.env.REPO_NAME));

	const configs: any = store.get('configs');
	const settings: any = store.get('appSetting');

	if (!settings) {
		launchAtStartup(true, false);
		LocalStore.setAllDefaultConfig();
	}

	// Setup Akita storage handler for IPC communication
	setupAkitaStorageHandler();
	// Set up theme listener for desktop windows
	new DesktopThemeListener();
	// default global
	setGlobalVariable(configs || {});
	// buttonResponse:
	// 0: User clicked "Remove Database"
	// 1: User clicked "Keep It"
	// undefined: No popup was shown (e.g. fresh install or no version change)
	const buttonResponse = await handleDesktopStartup();
	if (buttonResponse === 0) {
		await restartApp();
		return;
	}
	await launchSplashScreen();
	await setupDatabase();
	setAppVersion(configs);
	initialAppMenu();
	// Before any window loads: a window starting with a stored sign-in refreshes an expired access token at once,
	// and only the token sync keeps two windows from refreshing the same refresh token (the API refuses the second)
	setupDesktopAuthTokenSync();
	try {
		await checkOfflineMode(configs);
		timeTrackerWindow = await createTimeTrackerWindow(
			timeTrackerWindow,
			pathWindow.timeTrackerUi,
			pathWindow.preloadPath,
			false
		);

		await launchWidget(settings);
		if (configs && configs.isSetup) {
			await startServer(configs);
		} else {
			setupWindow = await appWindowManager.initSetupWindow(pathWindow.timeTrackerUi);
			setupWindow.show();
			splashScreen.close();
		}
	} catch (error) {
		throw new AppError('MAINWININIT', error);
	}
	await setupUpdater();
	removeMainListener();
	ipcMainHandler(store, startServer, knex, { ...environment }, timeTrackerWindow);
	// Retry any deep link that arrived before the app was fully ready.
	await protocolRouter.processPending();

	// Check for deep link in command line args (Windows first-launch).
	if (process.platform === 'win32') {
		const deepLinkArg = process.argv.find((arg) => arg.startsWith(`${appProtocol}://`));
		if (deepLinkArg) {
			log.info('Deep link found in command line:', deepLinkArg);
			await protocolRouter.route(deepLinkArg);
		}
	}
});

app.on('window-all-closed', () => {
	// On OS X it is common for applications and their menu bar
	// to stay active until the user quits explicitly with Cmd + Q
	if (process.platform !== 'darwin') {
		app.quit();
	}
});

app.commandLine.appendSwitch('disable-http2');

ipcMain.on('server_is_ready', async () => {
	log.info('Server is ready event received');
	const appConfig = LocalStore.getStore('configs');
	appConfig.serverConfigConnected = true;
	LocalStore.updateConfigSetting(appConfig);
	onWaitingServer = false;
	if (!isAlreadyRun) {
		console.log('Server is ready, starting the Desktop API...');
		serverDesktop = fork(path.join(__dirname, './desktop-api/main.js'));
		removeTimerListener();
		ipcTimer(
			store,
			knex,
			setupWindow,
			timeTrackerWindow,
			notificationWindow,
			settingsWindow,
			imageView,
			{ ...environment },
			createSettingsWindow,
			pathWindow,
			path.join(__dirname, '..', 'data', 'sound', 'snapshot-sound.wav'),
			alwaysOn
		);
		isAlreadyRun = true;
		timeTrackerWindow.webContents.send('ready_to_show_renderer');
	}
});

ipcMain.on('quit', quit);

ipcMain.on('minimize', () => {
	gauzyWindow.minimize();
});

ipcMain.on('maximize', () => {
	gauzyWindow.maximize();
});

ipcMain.on('restore', () => {
	gauzyWindow.restore();
});

ipcMain.on('restart_app', async (_, arg) => {
	await restartApp(arg);
});

ipcMain.on('save_additional_setting', (event, arg) => {
	LocalStore.updateAdditionalSetting(arg);
});

ipcMain.on('server_already_start', () => {
	if (!gauzyWindow && !isAlreadyRun) {
		gauzyWindow = timeTrackerWindow;
		gauzyWindow.show();
		isAlreadyRun = true;
	}
});

ipcMain.on('open_browser', async (event, arg) => {
	try {
		await openInBrowser(arg.url);
	} catch (error) {
		throw new AppError('MAINOPENEXT', error);
	}
});

ipcMain.on('restart_and_update', () => {
	setImmediate(() => {
		app.removeAllListeners('window-all-closed');
		autoUpdater.quitAndInstall(false);
		if (serverDesktop) serverDesktop.kill();
		if (serverGauzy) serverGauzy.kill();
		app.exit(0);
	});
});

ipcMain.on('check_database_connection', async (event, arg) => {
	try {
		const driver = await provider.check(arg);
		event.sender.send('setting_page_ipc', {
			type: 'database_status',
			data: {
				status: true,
				message: TranslateService.instant('TIMER_TRACKER.DIALOG.CONNECTION_DRIVER', { driver })
			}
		});
	} catch (error) {
		event.sender.send('setting_page_ipc', {
			type: 'database_status',
			data: {
				status: false,
				message: error.message
			}
		});
	}
});

ipcMain.on('launch_on_startup', (event, arg) => {
	launchAtStartup(arg.autoLaunch, arg.hidden);
});

ipcMain.on('minimize_on_startup', (event, arg) => {
	launchAtStartup(arg.autoLaunch, arg.hidden);
});

app.on('activate', () => {
	const configs = LocalStore.getStore('configs');
	if (gauzyWindow) {
		if (configs?.gauzyWindow) {
			gauzyWindow.show();
		}
	} else if (!onWaitingServer && configs && configs.isSetup && configs.serverConfigConnected && timeTrackerWindow) {
		// On macOS, it's common to re-create a window in the app when the
		// dock icon is clicked and there are no other windows open.
		gauzyWindow = timeTrackerWindow;
		gauzyWindow.show();
	} else {
		if (setupWindow) {
			setupWindow.show();
			if (!splashScreen?.isDestroyed()) {
				splashScreen?.close();
			}
		}
	}
});

ipcMain.handle('PREFERRED_LANGUAGE', (event, arg) => {
	const setting = store.get('appSetting');
	if (arg) {
		if (!setting) LocalStore.setDefaultApplicationSetting();
		TranslateService.preferredLanguage = arg;
		appWindowManager.settingWindow?.webContents?.send?.('preferred_language_change', arg);
	}
	return TranslateService.preferredLanguage;
});

app.on('before-quit', async (e) => {
	console.log('App is quitting');
	e.preventDefault();

	const appSetting = LocalStore.getStore('appSetting');

	if (appSetting && appSetting.timerStarted) {
		e.preventDefault();

		const exitConfirmationDialog = new DialogStopTimerExitConfirmation(
			new DesktopDialog(
				process.env.DESCRIPTION,
				TranslateService.instant('TIMER_TRACKER.DIALOG.EXIT'),
				timeTrackerWindow
			)
		);

		const button = await exitConfirmationDialog.show();

		if (button.response === 0) {
			willQuit = true;
			timeTrackerWindow.webContents.send('stop_from_tray', {
				quitApp: true
			});
		}
	} else {
		// soft download cancellation
		try {
			updater?.cancel();
		} catch (e) {
			console.error('ERROR: Occurred while cancel update:' + e);
			throw new AppError('MAINUPDTABORT', e);
		}

		if (serverDesktop) {
			try {
				serverDesktop.kill();
			} catch (error) {
				console.error('ERROR: Occurred while serverDesktop stop:' + error);
			}
		}

		if (serverGauzy) {
			try {
				serverGauzy.kill();
			} catch (error) {
				console.error('ERROR: Occurred while serverGauzy stop:' + error);
			}
		}

		app.exit(0);
	}
});

// On OS X it is common for applications and their menu bar
// to stay active until the user quits explicitly with Cmd + Q
function quit() {
	if (process.platform !== 'darwin') {
		app.quit();
	}
}

function launchAtStartup(autoLaunch, hidden) {
	switch (process.platform) {
		case 'darwin':
			app.setLoginItemSettings({
				openAtLogin: autoLaunch
			});
			break;
		case 'win32':
			app.setLoginItemSettings({
				openAtLogin: autoLaunch,
				path: app.getPath('exe'),
				args: hidden
					? ['--processStart', `"${exeName}"`, '--process-start-args', `"--hidden"`]
					: ['--processStart', `"${exeName}"`, '--process-start-args']
			});
			break;
		case 'linux':
			app.setLoginItemSettings({
				openAtLogin: autoLaunch
			});
			break;
		default:
			break;
	}
}

// A window with Node or a preload follows no link out of its own pages (a task description's link loaded the
// linked page with Node); the configured API stays reachable, where the social sign-in links start.
installNavigationGuard({ trustedUrls: () => [getApiBaseUrl(LocalStore.getStore('configs') || {})] });

// The social sign-in: the provider's pages open in a popup, and the timer window is told how the sign-in ended
// (a token, or the workspace picker's one-time code when the address has several workspaces)
installProviderSignIn({
	signInWindow: () => timeTrackerWindow,
	signInDetails: () => LocalStore.beforeRequestParams()
});

app.on('browser-window-created', (_, window) => {
	require('@electron/remote/main').enable(window.webContents);
});

ipcMain.handle('get-app-path', () => app.getAppPath());
ipcMain.handle('app_setting', () => LocalStore.getApplicationConfig());
ipcMain.handle('set-tray-icon', () => {
	return {
		activeIcon: path.join(__dirname, 'assets', 'icons', 'tray', 'icon@2x.png'),
		grayIcon: path.join(__dirname, 'assets', 'icons', 'tray', 'icon@2x_gray.png')
	};
});

ipcMain.handle('IS_OFFLINE', async () => {
	const configs: IConfig = LocalStore.getStore('configs');
	if (configs?.serverConfigConnected) {
		const offlineMode = DesktopOfflineModeHandler.instance;
		return offlineMode.enabled;
	}
	return false;
});

ipcMain.on('get-arch', (event) => {
	event.sender.send('get-arch', process.arch);
});

nativeTheme.on('updated', () => {
	const appSetting = LocalStore.getStore('appSetting');
	timeTrackerWindow?.webContents?.send?.('custom_tray_icon', {
		event: 'updateTheme',
		isStopped: !appSetting.timerStarted
	});
});
