/** The values that keep the plugin off without a word: unset, empty and `false`. */
const SILENTLY_OFF: ReadonlyArray<string | undefined> = [undefined, '', 'false'];

/**
 * Whether the integration hub plugin is loaded. Off unless `GAUZY_INTEGRATION_HUB_ENABLED` is exactly `true`; unset,
 * empty and `false` keep it off silently, any other value (`TRUE`, `1`, `yes`, ...) keeps it off and is reported once
 * through `warn`, which never repeats the value.
 *
 * Kept free of imports: `apps/api/src/plugins.ts` calls it while it builds its plugin list. Same contract as
 * `isChatEnabled` of `@gauzy/plugin-chat`.
 */
export function isIntegrationHubEnabled(
	env: Record<string, string | undefined> = process.env,
	warn: (message: string) => void = () => undefined
): boolean {
	const raw = env['GAUZY_INTEGRATION_HUB_ENABLED'];
	const isSilentlyOff = SILENTLY_OFF.includes(raw);
	if (isSilentlyOff) {
		return false;
	}
	if (raw === 'true') {
		return true;
	}
	warn('GAUZY_INTEGRATION_HUB_ENABLED is neither "true" nor "false"; the integration hub stays off (the default).');
	return false;
}
