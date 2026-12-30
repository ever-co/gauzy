import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of the feature, the same row the fresh-install seed writes from the core feature catalogue; the
 * plugin's seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const TIME_OFF_POLICIES_FEATURE_ROW = {
	name: 'Time-off policies',
	code: 'FEATURE_TIME_OFF_POLICIES',
	description: 'Balances with a ledger, policy assignments, accrual, holiday calendars, half days and hours.',
	image: null,
	link: 'pages/time-off/settings',
	status: 'info',
	icon: 'calendar-outline'
} as const;

/**
 * The feature code as the platform feature enum. The compiled enum belongs to the platform: a contributed code is
 * unioned into the catalogue at bootstrap, so it is an ordinary string by the time a guard reads it.
 *
 * @param code The feature code.
 * @returns The code, typed as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/** The feature code every time-off policies route is gated with through `@FeatureFlag`. */
export const TimeOffPoliciesFeatures = {
	TIME_OFF_POLICIES: feature(TIME_OFF_POLICIES_FEATURE_ROW.code)
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it and every time-off request, balance, policy and official holiday is kept and counted as before.
 */
export const TIME_OFF_POLICIES_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: TIME_OFF_POLICIES_FEATURE_ROW.code,
		name: TIME_OFF_POLICIES_FEATURE_ROW.name,
		description: TIME_OFF_POLICIES_FEATURE_ROW.description,
		icon: TIME_OFF_POLICIES_FEATURE_ROW.icon,
		link: TIME_OFF_POLICIES_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
