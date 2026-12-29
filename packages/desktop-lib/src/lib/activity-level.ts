import { LocalStore } from './desktop-store';

/**
 * Whether activity levels are measured: how much of the time the keyboard and mouse are in use.
 *
 * The timer window stores the answer (`measureActivityLevel`, sent with `update_timer_auth_config`) each time it reads
 * the signed-in user: `false` only when the organization has the time tracking controls and turned the measurement off.
 * Until it has, and for an organization without the controls, they are measured. Offline, the last answer applies.
 */
export function isActivityLevelMeasured(): boolean {
	return LocalStore.getStore('auth')?.measureActivityLevel !== false;
}
