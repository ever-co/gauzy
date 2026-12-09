import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the console feature, the same row the fresh-install seed writes from the core feature
 * catalogue; the plugin's seed migration writes it on an installation whose catalogue predates the console.
 */
export const ADMIN_CONSOLE_FEATURE_ROW = {
	name: 'Administration console',
	code: 'FEATURE_ADMIN_CONSOLE',
	description:
		'Setup, onboarding, translations and backups for tenants, and jobs, errors and health for the operator.',
	image: null,
	link: 'pages/settings/administration',
	status: 'info',
	icon: 'settings-2-outline'
} as const;

/**
 * The feature code, as the platform feature enum.
 *
 * The catalogue is a closed enumeration this package must not edit: a contributed code is unioned into it at
 * bootstrap, so the value is an ordinary string by the time a guard reads it.
 *
 * @param code The feature code.
 * @returns The code, as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/** The feature code every console route is gated with through `@FeatureFlag`. */
export const AdminConsoleFeatures = {
	ADMIN_CONSOLE: feature(ADMIN_CONSOLE_FEATURE_ROW.code)
} as const;

/**
 * The feature this plugin contributes. Off by default: with it off a tenant reaches no console route, sees no
 * console menu entry, and the console's jobs leave its data alone.
 */
export const ADMIN_CONSOLE_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: ADMIN_CONSOLE_FEATURE_ROW.code,
		name: ADMIN_CONSOLE_FEATURE_ROW.name,
		description: ADMIN_CONSOLE_FEATURE_ROW.description,
		icon: ADMIN_CONSOLE_FEATURE_ROW.icon,
		link: ADMIN_CONSOLE_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
