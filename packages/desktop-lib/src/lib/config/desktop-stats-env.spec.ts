import { applyDesktopStatsEnv, DESKTOP_LAUNCH_CONNECT_ENV, desktopStatsEnv } from './desktop-stats-env';

describe('desktopStatsEnv', () => {
	it('always declares a desktop installation and its release', () => {
		expect(desktopStatsEnv({}, '111.48.2', {})).toEqual({
			EVER_INSTALL_SOURCE: 'desktop',
			GAUZY_APP_VERSION: '111.48.2',
			EVER_CONNECT_ENABLED: 'true'
		});
		expect(desktopStatsEnv({ EVER_INSTALL_SOURCE: 'self-hosted' }, '1.2.3')['EVER_INSTALL_SOURCE']).toBe('desktop');
		expect(desktopStatsEnv(null, '', {})).toEqual({ EVER_INSTALL_SOURCE: 'desktop', EVER_CONNECT_ENABLED: 'true' });
	});

	it.each([
		['false', 'false'],
		['False', 'false'],
		[' OFF ', 'false'],
		['no', 'false'],
		['0', 'false'],
		['disabled', 'false'],
		['true', 'true'],
		['Yes', 'true'],
		['1', 'true'],
		['maybe', 'maybe']
	])('turns the switch "%s" typed in the settings into "%s"', (typed, sent) => {
		expect(desktopStatsEnv({ EVER_STATS_ENABLED: typed }, '1.0.0')['EVER_STATS_ENABLED']).toBe(sent);
	});

	it('removes a switch the user cleared, so an earlier false does not stay (in-process restart)', () => {
		const env: Record<string, string | undefined> = { EVER_STATS_ENABLED: 'false', OTHER: 'x' };
		applyDesktopStatsEnv(env, { EVER_STATS_ENABLED: '' }, '1.0.0', {});
		expect(env).toEqual({
			OTHER: 'x',
			EVER_INSTALL_SOURCE: 'desktop',
			GAUZY_APP_VERSION: '1.0.0',
			EVER_CONNECT_ENABLED: 'true',
			[DESKTOP_LAUNCH_CONNECT_ENV]: ''
		});
		// A switch the settings do not mention at all is left as the launch environment set it.
		const launched: Record<string, string | undefined> = { EVER_STATS_ENABLED: 'false' };
		applyDesktopStatsEnv(launched, {}, '1.0.0');
		expect(launched['EVER_STATS_ENABLED']).toBe('false');
		applyDesktopStatsEnv(launched, { EVER_STATS_ENABLED: 'on' }, '1.0.0');
		expect(launched['EVER_STATS_ENABLED']).toBe('true');
	});

	it('leaves an empty switch to the default', () => {
		expect(desktopStatsEnv({ EVER_STATS_ENABLED: '  ' }, '1.0.0')).not.toHaveProperty('EVER_STATS_ENABLED');
		expect(desktopStatsEnv({}, '1.0.0')).not.toHaveProperty('EVER_STATS_ENABLED');
	});

	describe('the Ever Platform connection', () => {
		// The setup wizard offers "Connect to Ever Platform" to the person who installs a server of their
		// own, and connecting starts under Integrations > Ever Platform: the API must load the module.
		// Loaded and not connected it sends nothing (ever-connect-request.db.spec.ts pins that).
		it('is loaded by default, so "Connect after setup" leads somewhere', () => {
			expect(desktopStatsEnv({}, '1.0.0', {})['EVER_CONNECT_ENABLED']).toBe('true');
			expect(desktopStatsEnv(null, '1.0.0', {})['EVER_CONNECT_ENABLED']).toBe('true');
			expect(desktopStatsEnv({ EVER_CONNECT_ENABLED: '  ' }, '1.0.0', {})['EVER_CONNECT_ENABLED']).toBe('true');
		});

		it.each([
			['false', 'false'],
			[' Off ', 'false'],
			['no', 'false'],
			['0', 'false'],
			['DISABLED', 'false'],
			['true', 'true'],
			['on', 'true'],
			['1', 'true'],
			['later', 'later']
		])('takes "%s" typed in the settings as "%s"', (typed, sent) => {
			expect(desktopStatsEnv({ EVER_CONNECT_ENABLED: typed }, '1.0.0')['EVER_CONNECT_ENABLED']).toBe(sent);
		});

		it('is switched off by the settings over the default, and back on when the setting is cleared', () => {
			const env: Record<string, string | undefined> = {};
			applyDesktopStatsEnv(env, { EVER_CONNECT_ENABLED: 'false' }, '1.0.0', {});
			expect(env['EVER_CONNECT_ENABLED']).toBe('false');
			applyDesktopStatsEnv(env, { EVER_CONNECT_ENABLED: '' }, '1.0.0', {});
			expect(env['EVER_CONNECT_ENABLED']).toBe('true');
		});

		it('keeps an operator\'s launch value when the settings say nothing, and the settings win over it', () => {
			expect(desktopStatsEnv({}, '1.0.0', { EVER_CONNECT_ENABLED: 'false' })['EVER_CONNECT_ENABLED']).toBe('false');
			expect(desktopStatsEnv({ EVER_CONNECT_ENABLED: ' ' }, '1.0.0', { EVER_CONNECT_ENABLED: 'off' })['EVER_CONNECT_ENABLED']).toBe('false');
			expect(desktopStatsEnv({ EVER_CONNECT_ENABLED: 'true' }, '1.0.0', { EVER_CONNECT_ENABLED: 'false' })['EVER_CONNECT_ENABLED']).toBe('true');
			expect(desktopStatsEnv({ EVER_CONNECT_ENABLED: 'false' }, '1.0.0', { EVER_CONNECT_ENABLED: 'true' })['EVER_CONNECT_ENABLED']).toBe('false');
			expect(desktopStatsEnv({}, '1.0.0', { EVER_CONNECT_ENABLED: '' })['EVER_CONNECT_ENABLED']).toBe('true');
		});

		it('reads the launch snapshot, not a value an earlier start wrote into the target', () => {
			const env: Record<string, string | undefined> = {};
			const launch = { EVER_CONNECT_ENABLED: undefined };
			applyDesktopStatsEnv(env, { EVER_CONNECT_ENABLED: 'false' }, '1.0.0', launch);
			applyDesktopStatsEnv(env, {}, '1.0.0', launch);
			expect(env['EVER_CONNECT_ENABLED']).toBe('true');
		});

		describe('across relaunches of Gauzy Desktop', () => {
			// `app.relaunch()` (a restart from the settings) starts the next process with this process's
			// environment, into which the server's switch was written. `relaunch` returns the next
			// process's environment and the launch snapshot it takes, as apps/desktop does.
			const relaunch = (env: Record<string, string | undefined>) => {
				const next = { ...env };
				return { env: next, launch: { ...next } };
			};

			it('goes back to the default when a switch set to false is cleared after a relaunch', () => {
				const first: Record<string, string | undefined> = {};
				applyDesktopStatsEnv(first, { EVER_CONNECT_ENABLED: 'false' }, '1.0.0', { ...first });
				expect(first['EVER_CONNECT_ENABLED']).toBe('false');

				const second = relaunch(first);
				applyDesktopStatsEnv(second.env, { EVER_CONNECT_ENABLED: '' }, '1.0.0', second.launch);
				expect(second.env['EVER_CONNECT_ENABLED']).toBe('true');

				const third = relaunch(second.env);
				applyDesktopStatsEnv(third.env, {}, '1.0.0', third.launch);
				expect(third.env['EVER_CONNECT_ENABLED']).toBe('true');
			});

			it("keeps the operator's launch value through relaunches", () => {
				const first: Record<string, string | undefined> = { EVER_CONNECT_ENABLED: 'false' };
				applyDesktopStatsEnv(first, { EVER_CONNECT_ENABLED: 'true' }, '1.0.0', { ...first });
				expect(first['EVER_CONNECT_ENABLED']).toBe('true');

				const second = relaunch(first);
				applyDesktopStatsEnv(second.env, { EVER_CONNECT_ENABLED: '' }, '1.0.0', second.launch);
				expect(second.env['EVER_CONNECT_ENABLED']).toBe('false');

				const third = relaunch(second.env);
				applyDesktopStatsEnv(third.env, { EVER_CONNECT_ENABLED: 'on' }, '1.0.0', third.launch);
				expect(third.env['EVER_CONNECT_ENABLED']).toBe('true');
				expect(third.env[DESKTOP_LAUNCH_CONNECT_ENV]).toBe('false');
			});

			it('stays on by default through relaunches when nothing switches it', () => {
				const first: Record<string, string | undefined> = {};
				applyDesktopStatsEnv(first, {}, '1.0.0', { ...first });
				const second = relaunch(first);
				applyDesktopStatsEnv(second.env, {}, '1.0.0', second.launch);
				expect(second.env['EVER_CONNECT_ENABLED']).toBe('true');
				expect(second.env[DESKTOP_LAUNCH_CONNECT_ENV]).toBe('');
			});
		});

		it('leaves the statistics switch alone', () => {
			expect(desktopStatsEnv({ EVER_CONNECT_ENABLED: 'false' }, '1.0.0')).not.toHaveProperty('EVER_STATS_ENABLED');
			expect(desktopStatsEnv({ EVER_STATS_ENABLED: 'false' }, '1.0.0', {})['EVER_CONNECT_ENABLED']).toBe('true');
		});
	});
});
