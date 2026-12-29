import { FeatureEnum } from '@gauzy/contracts';
import type { MigrationFeatureRow } from '@gauzy/core';
import { PluginFeatureContribution } from '@gauzy/plugin';

/** The catalogue row of attendance. Both rows are the ones the platform's catalogue holds for a fresh installation. */
const ATTENDANCE_ROW: MigrationFeatureRow = {
	name: 'Attendance',
	code: 'FEATURE_ATTENDANCE',
	description: 'Check-ins, attendance days, exceptions, remote work, corrections and overtime.',
	image: null,
	link: 'pages/attendance',
	status: 'info',
	icon: 'clock-outline'
};

/**
 * The catalogue row of the switch Ever Teams reads from the signed-in user to show its time, attendance and leave
 * screens. No route of this plugin is gated with it.
 */
const TEAMS_PEOPLE_SELF_SERVICE_ROW: MigrationFeatureRow = {
	name: 'People self-service in Ever Teams',
	code: 'FEATURE_TEAMS_PEOPLE_SELF_SERVICE',
	description: 'The time, attendance and leave screens employees use in Ever Teams.',
	image: null,
	link: 'settings/features',
	status: 'info',
	icon: 'person-done-outline'
};

/** The catalogue rows the plugin's seed migration writes on an installation whose catalogue predates the plugin. */
export const ATTENDANCE_FEATURE_ROWS: readonly MigrationFeatureRow[] = [ATTENDANCE_ROW, TEAMS_PEOPLE_SELF_SERVICE_ROW];

/**
 * The feature codes of the plugin: every route is gated with `ATTENDANCE` through `@FeatureFlag`.
 *
 * The compiled feature enum belongs to the platform: a contributed code is unioned into the catalogue at bootstrap, so
 * it is an ordinary string by the time a guard reads it.
 */
export const AttendanceFeatures = {
	ATTENDANCE: ATTENDANCE_ROW.code as FeatureEnum,
	TEAMS_PEOPLE_SELF_SERVICE: TEAMS_PEOPLE_SELF_SERVICE_ROW.code as FeatureEnum
} as const;

/** The contribution of one row, off by default. */
function contributionOf(row: MigrationFeatureRow): PluginFeatureContribution {
	const { code, name, description, icon, link } = row;
	return { code, name, description, icon, link, defaultEnabled: false };
}

/**
 * The features this plugin contributes, each off by default: until a tenant switches attendance on, no route of the
 * plugin answers it, and the timer, timesheets and time reports answer as before. The self-service switch stands on
 * its own, because leave screens need no attendance.
 */
export const ATTENDANCE_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] =
	ATTENDANCE_FEATURE_ROWS.map(contributionOf);
