import { isEverConnectEnabled } from '../ever-connect-enabled';

/**
 * The switch and the names of the usage report: the daily count of active employees of a linked organization, sent to
 * Ever Platform while its `usage_reporting` integration is enabled. Kept free of framework imports so the module can
 * decide whether to register the handler while it is being built.
 */

type Env = Record<string, string | undefined>;
type Warn = (message: string) => void;

/** The environment variable of the switch. */
export const USAGE_REPORTING_SWITCH = 'EVER_CONNECT_USAGE_REPORTING_ENABLED';

/** The integration the report runs under. */
export const USAGE_REPORTING = 'usage_reporting';

/** The one meter this release reports: the linked organization's active employees, a count. */
export const EMPLOYEES_METER = 'employees.reported';

/**
 * `EVER_CONNECT_USAGE_REPORTING_ENABLED`: only the exact value `true` turns the usage report on, and only on an
 * installation that loads the Ever Platform connection (`EVER_CONNECT_ENABLED=true`). Unset, empty and `false` keep it
 * off silently; any other value keeps it off with one warning that never repeats the value.
 */
export function isUsageReportingEnabled(env: Env = process.env, warn: Warn = () => undefined): boolean {
	if (!isEverConnectEnabled(env, () => undefined)) {
		return false;
	}
	const raw = env[USAGE_REPORTING_SWITCH];
	if (raw === undefined || raw === '' || raw === 'false') {
		return false;
	}
	if (raw !== 'true') {
		warn(`${USAGE_REPORTING_SWITCH} is neither "true" nor "false"; the usage report stays off (the default).`);
		return false;
	}
	return true;
}
