import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * A permission value this plugin declares, typed as the platform permission enum. The compiled enum belongs to the
 * platform: a contributed value is unioned into the catalogue at bootstrap, so it is an ordinary string by the time a
 * guard reads it.
 *
 * @param value The permission value.
 * @returns The value, typed as the platform permission enum.
 */
function permission(value: string): PermissionsEnum {
	return value as PermissionsEnum;
}

/** The permissions the plugin's routes are guarded with. Writing goals keeps the platform's `GOALS_EDIT`. */
export const PerformanceReviewsPermissions = {
	PERFORMANCE_SETTINGS_EDIT: permission('PERFORMANCE_SETTINGS_EDIT'),
	PERFORMANCE_CYCLE_MANAGE: permission('PERFORMANCE_CYCLE_MANAGE'),
	PERFORMANCE_REVIEWS_VIEW: permission('PERFORMANCE_REVIEWS_VIEW'),
	PERFORMANCE_REVIEW_MANAGE: permission('PERFORMANCE_REVIEW_MANAGE'),
	PERFORMANCE_CALIBRATE: permission('PERFORMANCE_CALIBRATE'),
	PERFORMANCE_REPORTS_VIEW: permission('PERFORMANCE_REPORTS_VIEW'),
	PERFORMANCE_SELF_SERVICE: permission('PERFORMANCE_SELF_SERVICE')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
/** What a manager reads and reviews stays limited to the people who report to them. */
const MANAGERS: string[] = [...ADMINISTRATORS, RolesEnum.MANAGER];
const EMPLOYEES: string[] = [...MANAGERS, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when a tenant is
 * provisioned, by the seed or by sign-up. The permission reload that runs on upgrade grants the platform's own
 * catalogue only, so a tenant that exists when this package's migrations run receives these keys from their grant
 * step.
 */
export const PERFORMANCE_REVIEWS_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: PerformanceReviewsPermissions.PERFORMANCE_SETTINGS_EDIT,
		label: 'Edit performance settings',
		group: 'ADMINISTRATION',
		description: 'Maintain focus areas, rating criteria, rating scales, review templates and performance settings.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PerformanceReviewsPermissions.PERFORMANCE_CYCLE_MANAGE,
		label: 'Manage review cycles',
		group: 'ADMINISTRATION',
		description: 'Create, launch, release and close review cycles, and propose bonuses from their results.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PerformanceReviewsPermissions.PERFORMANCE_REVIEWS_VIEW,
		label: 'View all reviews',
		group: 'ADMINISTRATION',
		description: 'Read the reviews of every employee, their responses and their scores.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PerformanceReviewsPermissions.PERFORMANCE_REVIEW_MANAGE,
		label: 'Review reports',
		group: 'GENERAL',
		description: 'Write the manager review of the people who report to you and approve their reviewers.',
		defaultFor: MANAGERS
	},
	{
		value: PerformanceReviewsPermissions.PERFORMANCE_CALIBRATE,
		label: 'Calibrate reviews',
		group: 'ADMINISTRATION',
		description: 'Run calibration sessions and change the final point of a review, with a reason.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PerformanceReviewsPermissions.PERFORMANCE_REPORTS_VIEW,
		label: 'View performance reports',
		group: 'GENERAL',
		description: 'Read the performance reports, charts and figures.',
		defaultFor: MANAGERS
	},
	{
		value: PerformanceReviewsPermissions.PERFORMANCE_SELF_SERVICE,
		label: 'Take part in reviews',
		group: 'GENERAL',
		description: 'Write the own self review, nominate reviewers, answer requests and give feedback.',
		defaultFor: EMPLOYEES
	}
];
