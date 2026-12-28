/** The values that keep the plugin off without a word: unset, empty and `false`. */
const SILENTLY_OFF: ReadonlyArray<string | undefined> = [undefined, '', 'false'];

/**
 * Whether the custom fields plugin is loaded. Off unless `GAUZY_CUSTOM_FIELDS_ENABLED` is exactly `true`; unset,
 * empty and `false` keep it off silently, any other value (`TRUE`, `1`, `yes`, ...) keeps it off and is reported once
 * through `warn`, which never repeats the value.
 *
 * Kept free of imports: `apps/api/src/plugins.ts` calls it while it builds its plugin list. Same contract as
 * `isIntegrationHubEnabled` of `@gauzy/plugin-integration-hub`.
 */
export function isCustomFieldsEnabled(
	env: Record<string, string | undefined> = process.env,
	warn: (message: string) => void = () => undefined
): boolean {
	const raw = env['GAUZY_CUSTOM_FIELDS_ENABLED'];
	const isSilentlyOff = SILENTLY_OFF.includes(raw);
	if (isSilentlyOff) {
		return false;
	}
	if (raw === 'true') {
		return true;
	}
	warn('GAUZY_CUSTOM_FIELDS_ENABLED is neither "true" nor "false"; custom fields stay off (the default).');
	return false;
}
