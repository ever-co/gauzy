/** The values that keep the plugin off without a word: unset, empty and `false`. */
const SILENTLY_OFF: ReadonlyArray<string | undefined> = [undefined, '', 'false'];

/**
 * Whether the AI agents plugin is loaded. Off unless `GAUZY_AI_AGENTS_ENABLED` is exactly `true`; unset, empty and
 * `false` keep it off silently, any other value (`TRUE`, `1`, `yes`, ...) keeps it off and is reported once through
 * `warn`, which never repeats the value.
 *
 * Kept free of imports: the plugin lists of the API and the worker call it while they are built. Same contract as
 * `isAdvancedAccessEnabled` of `@gauzy/plugin-advanced-access`.
 */
export function isAiAgentsEnabled(
	env: Record<string, string | undefined> = process.env,
	warn: (message: string) => void = () => undefined
): boolean {
	const raw = env['GAUZY_AI_AGENTS_ENABLED'];
	if (SILENTLY_OFF.includes(raw)) {
		return false;
	}
	if (raw === 'true') {
		return true;
	}
	warn('GAUZY_AI_AGENTS_ENABLED is neither "true" nor "false"; AI agents stay off (the default).');
	return false;
}
