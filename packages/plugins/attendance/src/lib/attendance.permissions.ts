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

/** The permissions the plugin's routes are guarded with. */
export const AttendancePermissions = {
	ATTENDANCE_CHECK_IN_OWN: permission('ATTENDANCE_CHECK_IN_OWN'),
	ATTENDANCE_VIEW: permission('ATTENDANCE_VIEW'),
	ATTENDANCE_EDIT: permission('ATTENDANCE_EDIT'),
	ATTENDANCE_REQUESTS_APPROVE: permission('ATTENDANCE_REQUESTS_APPROVE'),
	ATTENDANCE_OVERTIME_APPROVE: permission('ATTENDANCE_OVERTIME_APPROVE'),
	ATTENDANCE_SETTINGS_EDIT: permission('ATTENDANCE_SETTINGS_EDIT'),
	ATTENDANCE_DEVICES_MANAGE: permission('ATTENDANCE_DEVICES_MANAGE'),
	ATTENDANCE_LOCATION_VIEW: permission('ATTENDANCE_LOCATION_VIEW'),
	ATTENDANCE_REPORTS_VIEW: permission('ATTENDANCE_REPORTS_VIEW')
} as const;

/** Raw coordinates are read by administrators alone until a tenant grants the permission further. */
const LOCATION_READERS: string[] = [RolesEnum.ADMIN];
const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const MANAGERS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER];
const EMPLOYEES: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when the seed
 * provisions a tenant. The permission reload that runs on upgrade and the provisioning of a tenant created through
 * the API grant only the platform's own catalogue, so an existing tenant receives these keys from the grant step of
 * the migration that ships with the first route that checks them.
 *
 * What a manager sees and decides is narrowed to their own reports by the routes, not by the permission.
 */
export const ATTENDANCE_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: AttendancePermissions.ATTENDANCE_CHECK_IN_OWN,
		label: 'Check in and out',
		group: 'GENERAL',
		description: 'Check in and out, see the own attendance and file own requests and corrections.',
		defaultFor: EMPLOYEES
	},
	{
		value: AttendancePermissions.ATTENDANCE_VIEW,
		label: 'View attendance',
		group: 'GENERAL',
		description: 'Read check-ins, attendance days, exceptions, requests, overtime and who is present.',
		defaultFor: MANAGERS
	},
	{
		value: AttendancePermissions.ATTENDANCE_EDIT,
		label: 'Edit attendance',
		group: 'ADMINISTRATION',
		description: 'Mark, override and void days, exclude and import check-ins, resolve exceptions and lock periods.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AttendancePermissions.ATTENDANCE_REQUESTS_APPROVE,
		label: 'Approve attendance requests',
		group: 'ADMINISTRATION',
		description: 'Decide requests for remote and off-site work, corrections and overtime.',
		defaultFor: MANAGERS
	},
	{
		value: AttendancePermissions.ATTENDANCE_OVERTIME_APPROVE,
		label: 'Approve overtime statements',
		group: 'ADMINISTRATION',
		description: 'Build overtime statements and approve them for payroll.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AttendancePermissions.ATTENDANCE_SETTINGS_EDIT,
		label: 'Edit attendance settings',
		group: 'ADMINISTRATION',
		description:
			'Set the sources, thresholds, channels and rules of attendance, work locations and overtime types.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AttendancePermissions.ATTENDANCE_DEVICES_MANAGE,
		label: 'Manage check-in devices',
		group: 'ADMINISTRATION',
		description: 'Register kiosks, terminals and integrations, and rotate or revoke their credentials.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: AttendancePermissions.ATTENDANCE_LOCATION_VIEW,
		label: 'View check-in coordinates',
		group: 'ADMINISTRATION',
		description: 'Read the raw coordinates of a check-in; every read is written to the access audit.',
		defaultFor: LOCATION_READERS
	},
	{
		value: AttendancePermissions.ATTENDANCE_REPORTS_VIEW,
		label: 'View attendance reports',
		group: 'GENERAL',
		description: 'Open and export the reports on attendance, lateness, absence and overtime.',
		defaultFor: MANAGERS
	}
];
