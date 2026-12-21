export enum TimerActionTypeEnum {
	START_TIMER = 'startTimer',
	STOP_TIMER = 'stopTimer'
}

export enum TimerSyncStateEnum {
	PENDING = 'pending',
	SYNCING = 'syncing',
	SYNCED = 'synced',
	FAILED = 'failed'
}

export interface DesktopSetupConfig extends IDesktopSecret {
	port?: string;
	portUi?: string;
	host?: string;
	protocol?: string;
	isSetup?: boolean;
	serverUrl?: string;
	isLocalServer?: boolean;
	/**
	 * Gauzy Server and Gauzy API Server: whether other computers on the network may connect to the API
	 * and the web UI. Only `false` turns it off (an install from before the setting has none). Gauzy
	 * Desktop's integrated server ignores it and accepts connections from the same computer only.
	 */
	lanAccess?: boolean | null;
	postgres?: {
		dbHost: string;
		dbPort: string;
		dbName: string;
		dbUsername: string;
		dbPassword: string;
	};
	db?: string;
	aw?: boolean;
	awHost?: string;
	wakatime?: boolean;
	gauzyWindow?: boolean;
	timeTrackerWindow?: boolean;
	serverConfigConnected?: boolean;
	secureProxy?: {
		secure: boolean;
		enable: boolean;
		ssl: {
			key: string;
			cert: string;
		};
	};
	autoStart?: boolean;
}

export interface IDesktopSecret {
	secret: {
		jwt: string;
		refresh_token: string;
		/** JWT_VERIFICATION_TOKEN_SECRET of the local API (email-confirmation tokens). Generated per install. */
		verification_token?: string;
		/** EXPRESS_SESSION_SECRET of the local API. Generated per install. */
		session?: string;
	}
}

/**
 * The screenshot sound chosen on one computer in the desktop apps (#6715): a copy of the file the user picked, kept in
 * the app's own data folder so that it stays on that computer and keeps playing when the original is moved or deleted.
 */
export interface IDesktopScreenshotSound {
	/** The copy that is played, inside the app's data folder. */
	path: string;
	/** The name of the file the user picked, shown in the settings. */
	name: string;
}

/** IPC channels (`ipcRenderer.invoke`) of the custom screenshot sound, answered with an {@link IDesktopScreenshotSoundResult}. */
export enum DesktopScreenshotSoundChannel {
	/** Asks for a sound file and uses a copy of it from now on. */
	CHOOSE = 'SELECT_SCREENSHOT_SOUND',
	/** Goes back to the sound bundled with the app. */
	RESET = 'RESET_SCREENSHOT_SOUND'
}

/** Why a picked file was not used as the screenshot sound. */
export enum DesktopScreenshotSoundError {
	/** Not one of the supported audio formats. */
	UNSUPPORTED = 'unsupported',
	/** Larger than a short notification sound needs to be. */
	TOO_LARGE = 'too_large',
	/** It could not be read or copied. */
	FAILED = 'failed'
}

export interface IDesktopScreenshotSoundResult {
	/** The custom sound in use now, `null` for the bundled sound. */
	sound: IDesktopScreenshotSound | null;
	/** The file dialog was closed without a choice: nothing changed. */
	canceled?: boolean;
	/** The picked file was refused: nothing changed. */
	error?: DesktopScreenshotSoundError;
}

/** The sound settings a desktop window reads with {@link DesktopSoundSettingsChannel.GET}, without the rest of the settings. */
export interface IDesktopSoundSettings {
	/** Whether a short sound plays when this computer starts or stops tracking (#7141). Off unless switched on. */
	timerStartStopSound: boolean;
}

/** IPC channels (`ipcRenderer.invoke`) of the sound settings. */
export enum DesktopSoundSettingsChannel {
	/** Answers with the {@link IDesktopSoundSettings}. */
	GET = 'GET_SOUND_SETTINGS'
}

/**
 * IPC channels that keep the token pair of one sign-in the same in every window of a desktop app.
 *
 * The Gauzy window hands its sign-in to the timer window, so both hold the same refresh token, and the API replaces a
 * refresh token each time it is used: the window that did not refresh would hold one the API refuses. So a window
 * refreshes only in its turn, tells the main process the pair it got, and the main process keeps it (in the auth store
 * it already keeps the sign-in in) and tells the other windows, which take it over.
 */
export enum DesktopAuthTokenChannel {
	/**
	 * `invoke`, before a refresh, with an {@link IDesktopAuthTokenRequest}. Waits while a refresh runs (of another
	 * window, or another one of the same window), then answers with an {@link IDesktopAuthTokenTurn}.
	 */
	BEFORE_REFRESH = 'AUTH_TOKENS_BEFORE_REFRESH',
	/** `invoke`, after the refresh of a turn, with an {@link IDesktopAuthTokenReport}: it ends that turn only. */
	AFTER_REFRESH = 'AUTH_TOKENS_AFTER_REFRESH',
	/** `invoke` with an {@link IDesktopAuthTokenRequest}: answers with a newer pair of the same session, or `null`. */
	NEWER = 'AUTH_TOKENS_NEWER',
	/** Sent by the main process when the pair changed, with no token: a window asks {@link NEWER} for it. */
	CHANGED = 'AUTH_TOKENS_CHANGED'
}

/** An access token and the refresh token issued with it. */
export interface IDesktopAuthTokens {
	token: string;
	refreshToken: string;
}

/** What a window sends with {@link DesktopAuthTokenChannel.BEFORE_REFRESH} and {@link DesktopAuthTokenChannel.NEWER}. */
export interface IDesktopAuthTokenRequest {
	/** The refresh token the window holds. */
	refreshToken: string;
	/** Only a newer pair is wanted: when there is none, the answer gives no turn (asked after a failed refresh). */
	onlyIfNewer?: boolean;
}

/** The answer to {@link DesktopAuthTokenChannel.BEFORE_REFRESH}. */
export interface IDesktopAuthTokenTurn {
	/** A newer pair of the same session than the one the window holds: the window takes it over. */
	tokens: IDesktopAuthTokens | null;
	/**
	 * Whether the window refreshes now, with the refresh token of `tokens` when given, else with its own. It holds the
	 * turn until it sends {@link DesktopAuthTokenChannel.AFTER_REFRESH}; another refresh asked for meanwhile waits.
	 */
	refresh: boolean;
	/** Which turn this is, given with `refresh`: sent back with {@link DesktopAuthTokenChannel.AFTER_REFRESH}. */
	turn?: number;
}

/** What a window sends with {@link DesktopAuthTokenChannel.AFTER_REFRESH}: the pair it got, none when it failed. */
export interface IDesktopAuthTokenReport extends Partial<IDesktopAuthTokens> {
	/** The turn the refresh ran in ({@link IDesktopAuthTokenTurn.turn}). */
	turn?: number;
}

export type TLogLevel = 'info' | 'warn' | 'error' | 'all';
export type TServiceName = 'timer' | 'screenshot' | 'timeslot' | 'all';
export type TSyncStatus = 'pending' | 'success' | 'failure' | 'all';


export interface ILogRequest {
    message: string; // REQUIRED
    logLevel?: TLogLevel;
    serviceName?: TServiceName;
};

export interface ILogItems {
	id: number;
	logLevel: TLogLevel;
	serviceName: TServiceName;
	message: string;
	createdAt: Date;
}

export interface ILogRequestPage {
	limit: number;
	serviceName: TServiceName;
	page: number;
	logLevel?: TLogLevel;
}

export interface IOSInfo {
	os: NodeJS.Platform;
	arch: NodeJS.Architecture;
	version: string;
}

/**
 * IPC channel (`ipcRenderer.invoke`) answered by the main process of Gauzy Server and Gauzy API
 * Server with this computer's network addresses ({@link IDesktopNetworkAddress}[], best first).
 */
export const DESKTOP_NETWORK_ADDRESSES_CHANNEL = 'GET_NETWORK_ADDRESSES';

/**
 * A network address of the computer a desktop server app runs on, as offered next to the
 * "Server Hostname / IP Address" setting. Read from the operating system only (no online lookup).
 */
export interface IDesktopNetworkAddress {
	/** The network interface, such as `Wi-Fi`, `Ethernet`, `eth0` or `en0`. */
	name: string;
	/** The address, IPv6 without brackets, such as `192.168.1.20` or `fd00::20`. */
	address: string;
	family: 'IPv4' | 'IPv6';
	/** Whether the interface looks like a virtual machine, container or VPN adapter (listed last). */
	virtual: boolean;
}

// Combine them into a union
export type AuditLogArgs = ILogRequest;
