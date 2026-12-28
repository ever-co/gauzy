import { FeatureEnum } from '@gauzy/contracts';
import type { MigrationFeatureRow } from '@gauzy/core';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The catalogue row of shifts, the one the platform's feature catalogue holds for a fresh installation; the plugin's
 * seed migration writes it on an installation whose catalogue predates the plugin.
 */
export const SHIFTS_FEATURE_ROW: MigrationFeatureRow = {
	name: 'Shifts',
	code: 'FEATURE_SHIFTS',
	description: 'Shift templates and patterns, the roster, open shifts and trades, working-time rules and demand.',
	image: null,
	link: 'pages/shifts/roster',
	status: 'info',
	icon: 'calendar-outline'
};

/**
 * The feature code every shifts route is gated with through `@FeatureFlag`.
 *
 * The compiled feature enum belongs to the platform: a contributed code is unioned into the catalogue at bootstrap, so
 * it is an ordinary string by the time a guard reads it.
 */
export const ShiftsFeatures = {
	SHIFTS: SHIFTS_FEATURE_ROW.code as FeatureEnum
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it and availability is kept and shown as before. It works without attendance, and attendance without it.
 */
export const SHIFTS_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: SHIFTS_FEATURE_ROW.code,
		name: SHIFTS_FEATURE_ROW.name,
		description: SHIFTS_FEATURE_ROW.description,
		icon: SHIFTS_FEATURE_ROW.icon,
		link: SHIFTS_FEATURE_ROW.link,
		defaultEnabled: false
	}
];
