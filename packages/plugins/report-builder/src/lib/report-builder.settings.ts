import { PluginSettingContribution } from '@gauzy/plugin';

/** The setting keys this plugin reads. */
export const ReportBuilderSetting = {
	MAX_SCHEDULES_PER_USER: 'reports.maxSchedulesPerUser'
} as const;

/** The declared defaults, in the shape the services read them. */
export const REPORT_BUILDER_SETTING_DEFAULTS = {
	maxSchedulesPerUser: 50
} as const;

/**
 * The settings this plugin declares. The value always comes from the platform settings store; the `default` here is
 * the fallback the code is written against.
 */
export const REPORT_BUILDER_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	{
		key: ReportBuilderSetting.MAX_SCHEDULES_PER_USER,
		type: 'number',
		default: REPORT_BUILDER_SETTING_DEFAULTS.maxSchedulesPerUser,
		scope: 'TENANT',
		description: 'The most report schedules one user may own; creating one more is refused.'
	}
];
