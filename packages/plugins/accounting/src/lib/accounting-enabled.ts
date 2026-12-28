/**
 * Whether the accounting plugin is loaded. Off unless `GAUZY_ACCOUNTING_ENABLED` is exactly `true`; unset, empty and
 * `false` keep it off silently, any other value (`TRUE`, `1`, `yes`, ...) keeps it off and is reported once through
 * `warn`, which never repeats the value.
 *
 * Kept free of imports: `apps/api/src/plugins.ts` and `apps/worker/src/plugins.ts` call it while they build their
 * plugin lists. Same contract as `isReportBuilderEnabled` of `@gauzy/plugin-report-builder`.
 */
export function isAccountingEnabled(
	env: Record<string, string | undefined> = process.env,
	warn: (message: string) => void = () => undefined
): boolean {
	const raw = env['GAUZY_ACCOUNTING_ENABLED'];
	const isUnset = raw === undefined || raw === '';
	if (isUnset || raw === 'false') {
		return false;
	}
	if (raw === 'true') {
		return true;
	}
	warn('GAUZY_ACCOUNTING_ENABLED is neither "true" nor "false"; accounting stays off (the default).');
	return false;
}
