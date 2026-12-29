import { runInThisContext } from 'node:vm';

/** UTC−4 all year: midnight UTC is still the day before there. */
export const WEST = 'America/Caracas';

/**
 * Runs `body` with the clock in `zone`, as a browser there would be. Jest hands each test file a copy of `process.env`,
 * so setting `TZ` on it changes nothing: Node reads the host process's `env.TZ`.
 */
export function inZone<T>(zone: string, body: () => T): T {
	const host = runInThisContext('process') as NodeJS.Process;
	const previous = host.env['TZ'];
	const current = Intl.DateTimeFormat().resolvedOptions().timeZone;
	host.env['TZ'] = zone;
	try {
		return body();
	} finally {
		// Deleting `TZ` does not reset the clock's zone: set the one before first.
		host.env['TZ'] = previous ?? current;
		if (previous === undefined) {
			delete host.env['TZ'];
		}
	}
}
