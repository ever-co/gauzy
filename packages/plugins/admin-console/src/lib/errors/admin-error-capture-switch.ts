/** The deployment's switch for the error log's capture. */
export const ADMIN_ERROR_CAPTURE_ENV = 'GAUZY_ADMIN_ERROR_CAPTURE_ENABLED';

/**
 * Whether this process captures error occurrences: off unless `GAUZY_ADMIN_ERROR_CAPTURE_ENABLED` is exactly `true`.
 * Unset, empty and `false` keep it off silently; any other value keeps it off and is reported once through `warn`,
 * which never repeats the value.
 *
 * The operator decides, not a tenant: capture covers every tenant's server errors on every process once any tenant
 * turns the console on, and every process writes them to the one shared database.
 *
 * @param env The variables of the process.
 * @param warn Told of a value that is neither `true` nor `false`.
 */
export function isAdminErrorCaptureEnabled(
	env: Record<string, string | undefined> = process.env,
	warn: (message: string) => void = () => undefined
): boolean {
	const raw = env[ADMIN_ERROR_CAPTURE_ENV];
	if (raw === undefined || raw === '' || raw === 'false') {
		return false;
	}
	if (raw === 'true') {
		return true;
	}
	warn(`${ADMIN_ERROR_CAPTURE_ENV} is neither "true" nor "false"; the error log captures nothing (the default).`);
	return false;
}
