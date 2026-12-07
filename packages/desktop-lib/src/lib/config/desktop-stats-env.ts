/**
 * Where Gauzy Desktop keeps the `EVER_CONNECT_ENABLED` its operator launched it with (empty: none), for
 * its own relaunches. {@link applyDesktopStatsEnv} writes the server's switch into `process.env`, and
 * `app.relaunch()` (a restart from the settings, for one) starts the next process with that
 * environment, so the next process would read the app's own value as the operator's: a switch set to
 * `false` and then cleared would stay off. The next process reads the operator's value from here.
 */
export const DESKTOP_LAUNCH_CONNECT_ENV = 'GAUZY_DESKTOP_LAUNCH_EVER_CONNECT_ENABLED';

/**
 * The switches of the launch environment this module reads, as they were when the app started: the
 * desktop app writes the server's settings into `process.env` at each start of its server.
 */
const LAUNCH_ENV: Readonly<Record<string, string | undefined>> = Object.freeze({
	EVER_CONNECT_ENABLED: typeof process === 'undefined' ? undefined : process.env['EVER_CONNECT_ENABLED'],
	[DESKTOP_LAUNCH_CONNECT_ENV]: typeof process === 'undefined' ? undefined : process.env[DESKTOP_LAUNCH_CONNECT_ENV]
});

/**
 * The anonymous usage statistics settings, and the Ever Platform connection switch, of the API a
 * desktop app runs locally (Gauzy Desktop with its integrated server, Gauzy Server, Gauzy API Server).
 *
 * - `EVER_INSTALL_SOURCE=desktop`: the report counts the installation as a desktop one. Applied
 *   after the user's additional settings, so it cannot be changed there.
 * - `GAUZY_APP_VERSION`: the release of the desktop app, so the report carries it (the API reads
 *   it; a desktop build sets nothing else).
 * - `EVER_STATS_ENABLED`: the settings field is free text, while the API switches the statistics
 *   off only for the exact value `false`. `false`, `off`, `no`, `0` and `disabled`, in any case and
 *   with spaces around, become `false`; `true`, `on`, `yes` and `1` become `true`; anything else is
 *   passed on unchanged (the API keeps the default, on, and logs a warning).
 * - `EVER_CONNECT_ENABLED`: the value in the settings (the same spellings as above), else the value
 *   the app was launched with, else `true`. The person who installs a server of their own is offered
 *   "Connect to Ever Platform" in the setup wizard, and connecting starts under Integrations > Ever
 *   Platform, which needs the connection module loaded. Loaded and not connected, it sends nothing and
 *   schedules nothing until that person submits a connect code (see the `@gauzy/plugin-ever-connect`
 *   README, "When nothing is sent"). An operator who launches the app with `EVER_CONNECT_ENABLED=false`
 *   keeps it off. An unknown value is passed on unchanged: the API then keeps the module off and logs
 *   it once.
 *
 * @param additional - The user's additional settings (`LocalStore.getAdditionalConfig()`).
 * @param version - The release of the desktop app (`app.getVersion()`).
 * @param launch - The environment the app was launched with, before any start of its server wrote to
 *   it (default: the snapshot taken when this module loaded), so a value set for an earlier start
 *   does not read as the operator's.
 */
/**
 * Applies {@link desktopStatsEnv} to `target` (the process environment of an integrated server): a
 * switch the user cleared in the settings is removed, so a value from an earlier start does not stay.
 * The operator's `EVER_CONNECT_ENABLED` is the one an earlier process of this app recorded under
 * {@link DESKTOP_LAUNCH_CONNECT_ENV}, else the launch environment's own; it is recorded in `target`
 * too, so a relaunched process inherits the operator's value, not the one written here.
 */
export function applyDesktopStatsEnv(
	target: Record<string, string | undefined>,
	additional: object | null | undefined,
	version: string,
	launch: Readonly<Record<string, string | undefined>> = LAUNCH_ENV
): void {
	const recorded = launch?.[DESKTOP_LAUNCH_CONNECT_ENV];
	const operator = recorded !== undefined ? recorded : launch?.['EVER_CONNECT_ENABLED'];
	const env = desktopStatsEnv(additional, version, { ...launch, EVER_CONNECT_ENABLED: operator });
	if (!('EVER_STATS_ENABLED' in env) && additional && 'EVER_STATS_ENABLED' in additional) {
		delete target['EVER_STATS_ENABLED'];
	}
	Object.assign(target, env);
	target[DESKTOP_LAUNCH_CONNECT_ENV] = operator ?? '';
}

export function desktopStatsEnv(
	additional: object | null | undefined,
	version: string,
	launch: Readonly<Record<string, string | undefined>> = LAUNCH_ENV
): Record<string, string> {
	const env: Record<string, string> = { EVER_INSTALL_SOURCE: 'desktop' };
	if (typeof version === 'string' && version.trim()) {
		env['GAUZY_APP_VERSION'] = version.trim();
	}
	const settings = additional as Record<string, unknown> | null | undefined;
	const stats = settingSwitch(settings?.['EVER_STATS_ENABLED']);
	if (stats !== undefined) {
		env['EVER_STATS_ENABLED'] = stats;
	}
	env['EVER_CONNECT_ENABLED'] =
		settingSwitch(settings?.['EVER_CONNECT_ENABLED']) ?? settingSwitch(launch?.['EVER_CONNECT_ENABLED']) ?? 'true';
	return env;
}

/**
 * A switch typed in the settings, as the API reads it: `false`, `off`, `no`, `0` and `disabled` (any
 * case, spaces around) become `false`; `true`, `on`, `yes` and `1` become `true`; any other text is
 * passed on unchanged; an empty or missing value is `undefined` (the default applies).
 */
function settingSwitch(raw: unknown): string | undefined {
	if (typeof raw !== 'string' || raw.trim() === '') {
		return undefined;
	}
	const value = raw.trim().toLowerCase();
	if (['false', 'off', 'no', '0', 'disabled'].includes(value)) {
		return 'false';
	}
	if (['true', 'on', 'yes', '1'].includes(value)) {
		return 'true';
	}
	return raw;
}
