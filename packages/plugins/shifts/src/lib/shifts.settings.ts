import { IShiftSettings } from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

/** The organization settings the plugin reads, by the name each has in {@link IShiftSettings}. */
export const ShiftsSettingKeys = {
	patternHorizonWeeks: 'shifts.patternHorizonWeeks',
	autoApproveCostLimit: 'shifts.autoApproveCostLimit',
	autoApproveCostLimitByLocation: 'shifts.autoApproveCostLimitByLocation'
} as const satisfies Record<keyof IShiftSettings, string>;

/** The rules of an organization that has set none: a trade that costs more goes to the manager. */
export const SHIFTS_SETTING_DEFAULTS: Readonly<IShiftSettings> = {
	patternHorizonWeeks: 8,
	autoApproveCostLimit: '0',
	autoApproveCostLimitByLocation: {}
};

/**
 * The settings this plugin declares, resolved per organization. They are read only while `FEATURE_SHIFTS` is on.
 * Whether an employee may have several shifts on a date is a rule of attendance, `attendance.allowSeveralShiftsPerDay`.
 */
export const SHIFTS_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: ShiftsSettingKeys.patternHorizonWeeks,
		type: 'number',
		default: SHIFTS_SETTING_DEFAULTS.patternHorizonWeeks,
		scope: 'ORGANIZATION',
		description: 'How many weeks ahead assignments are created from repeating patterns.'
	},
	{
		key: ShiftsSettingKeys.autoApproveCostLimit,
		type: 'string',
		default: SHIFTS_SETTING_DEFAULTS.autoApproveCostLimit,
		scope: 'ORGANIZATION',
		description:
			"The labor cost a pickup, offer or swap may add and still be approved on its own, in the organization's currency."
	},
	{
		key: ShiftsSettingKeys.autoApproveCostLimitByLocation,
		type: 'json',
		default: SHIFTS_SETTING_DEFAULTS.autoApproveCostLimitByLocation,
		scope: 'ORGANIZATION',
		description: 'That limit for the locations that have one of their own, by location.'
	}
];
