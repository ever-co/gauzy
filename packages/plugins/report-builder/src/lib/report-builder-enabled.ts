/**
 * Whether the report builder plugin is loaded. Off unless `GAUZY_REPORT_BUILDER_ENABLED` is exactly `true`; unset,
 * empty and `false` keep it off silently, any other value (`TRUE`, `1`, `yes`, ...) keeps it off and is reported once
 * through `warn`, which never repeats the value.
 *
 * Kept free of imports: `apps/api/src/plugins.ts` calls it while it builds its plugin list. Same contract as
 * `isChatEnabled` of `@gauzy/plugin-chat`.
 */
export function isReportBuilderEnabled(
	env: Record<string, string | undefined> = process.env,
	warn: (message: string) => void = () => undefined
): boolean {
	const raw = env['GAUZY_REPORT_BUILDER_ENABLED'];
	const isUnset = raw === undefined || raw === '';
	if (isUnset || raw === 'false') {
		return false;
	}
	if (raw === 'true') {
		return true;
	}
	warn('GAUZY_REPORT_BUILDER_ENABLED is neither "true" nor "false"; the report builder stays off (the default).');
	return false;
}
