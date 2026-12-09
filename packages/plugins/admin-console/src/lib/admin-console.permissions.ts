import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * Carries a permission value this plugin declares.
 *
 * The platform's permission catalogue is a closed enumeration this package must not edit: a contributed value is
 * unioned into it at bootstrap, so it is an ordinary string by the time a guard reads it.
 *
 * @param value The permission value.
 * @returns The value in the shape the guard reads its metadata in.
 */
const permission = (value: string): PermissionsEnum => value as PermissionsEnum;

/** The permissions the console routes are guarded with. */
export const AdminConsolePermissions = {
	ADMIN_CONSOLE_VIEW: permission('ADMIN_CONSOLE_VIEW'),
	ADMIN_SETUP_RUN: permission('ADMIN_SETUP_RUN'),
	ADMIN_ONBOARDING_MANAGE: permission('ADMIN_ONBOARDING_MANAGE'),
	ADMIN_NAVIGATION_MANAGE: permission('ADMIN_NAVIGATION_MANAGE'),
	ADMIN_TRANSLATIONS_MANAGE: permission('ADMIN_TRANSLATIONS_MANAGE'),
	ADMIN_TELEMETRY_MANAGE: permission('ADMIN_TELEMETRY_MANAGE'),
	ADMIN_BACKUPS_MANAGE: permission('ADMIN_BACKUPS_MANAGE'),
	ADMIN_RESTORE_RUN: permission('ADMIN_RESTORE_RUN'),
	ADMIN_CONFIG_SNAPSHOTS_MANAGE: permission('ADMIN_CONFIG_SNAPSHOTS_MANAGE'),
	ADMIN_ERRORS_VIEW: permission('ADMIN_ERRORS_VIEW'),
	ADMIN_JOBS_VIEW: permission('ADMIN_JOBS_VIEW'),
	ADMIN_JOBS_MANAGE: permission('ADMIN_JOBS_MANAGE'),
	ADMIN_HEALTH_VIEW: permission('ADMIN_HEALTH_VIEW'),
	ADMIN_HEALTH_MANAGE: permission('ADMIN_HEALTH_MANAGE'),
	ADMIN_OPERATIONS_RUN: permission('ADMIN_OPERATIONS_RUN')
} as const;

/** Restore and the installation keys: the installation keys also need the operator rule on every route. */
const SUPER_ADMIN_ONLY: string[] = [RolesEnum.SUPER_ADMIN];
const TENANT_ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const CONSOLE_READERS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when a tenant is
 * provisioned; an existing tenant receives it through the permission reload, which only inserts missing rows.
 * Employees need none: checklists, tours, help, their own operations and translation proposals take no key.
 */
export const ADMIN_CONSOLE_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: AdminConsolePermissions.ADMIN_CONSOLE_VIEW,
		label: 'View the administration console',
		group: 'ADMINISTRATION',
		description: 'Open the console home, the activation level and the adoption view of the tenant.',
		defaultFor: CONSOLE_READERS
	},
	{
		value: AdminConsolePermissions.ADMIN_SETUP_RUN,
		label: 'Run the setup wizard',
		group: 'ADMINISTRATION',
		description: 'Open the setup wizard again, apply or skip its steps and seed the missing reference records.',
		defaultFor: TENANT_ADMINISTRATORS
	},
	{
		value: AdminConsolePermissions.ADMIN_ONBOARDING_MANAGE,
		label: 'Manage onboarding',
		group: 'ADMINISTRATION',
		description: 'Assign and edit checklists, author and publish tours, add help items and reset progress.',
		defaultFor: TENANT_ADMINISTRATORS
	},
	{
		value: AdminConsolePermissions.ADMIN_NAVIGATION_MANAGE,
		label: 'Arrange navigation',
		group: 'ADMINISTRATION',
		description:
			'Arrange the menu, the header menus, the home tiles and the landing page per role and access profile.',
		defaultFor: TENANT_ADMINISTRATORS
	},
	{
		value: AdminConsolePermissions.ADMIN_TRANSLATIONS_MANAGE,
		label: 'Manage translations',
		group: 'ADMINISTRATION',
		description: 'Enable languages, override interface texts, import and export them and review proposals.',
		defaultFor: TENANT_ADMINISTRATORS
	},
	{
		value: AdminConsolePermissions.ADMIN_TELEMETRY_MANAGE,
		label: 'Manage usage choices',
		group: 'ADMINISTRATION',
		description: 'Choose what the tenant shares with the installation report and delete its stored counters.',
		defaultFor: TENANT_ADMINISTRATORS
	},
	{
		value: AdminConsolePermissions.ADMIN_BACKUPS_MANAGE,
		label: 'Manage backups',
		group: 'ADMINISTRATION',
		description: 'Set the backup policy, take and download backups, pin them and read the restore drills.',
		defaultFor: TENANT_ADMINISTRATORS
	},
	{
		value: AdminConsolePermissions.ADMIN_RESTORE_RUN,
		label: 'Restore a backup',
		group: 'ADMINISTRATION',
		description: 'Preview and restore a backup into a new tenant, the same tenant or one organization.',
		defaultFor: SUPER_ADMIN_ONLY
	},
	{
		value: AdminConsolePermissions.ADMIN_CONFIG_SNAPSHOTS_MANAGE,
		label: 'Manage configuration snapshots',
		group: 'ADMINISTRATION',
		description: 'Take, compare, export, import and promote configuration snapshots of the tenant.',
		defaultFor: TENANT_ADMINISTRATORS
	},
	{
		value: AdminConsolePermissions.ADMIN_ERRORS_VIEW,
		label: 'View the error log',
		group: 'ADMINISTRATION',
		description:
			'Read the error groups of the tenant without stacks; the operator also reads stacks and sets their status.',
		defaultFor: TENANT_ADMINISTRATORS
	},
	{
		value: AdminConsolePermissions.ADMIN_JOBS_VIEW,
		label: 'View jobs, workers and queues',
		group: 'ADMINISTRATION',
		description:
			'Read the scheduled jobs, their run ledger, the workers and the queues of the installation (operator only).',
		defaultFor: SUPER_ADMIN_ONLY
	},
	{
		value: AdminConsolePermissions.ADMIN_JOBS_MANAGE,
		label: 'Manage jobs',
		group: 'ADMINISTRATION',
		description: 'Pause, resume, reschedule and run jobs now, and replay or discard dead letters (operator only).',
		defaultFor: SUPER_ADMIN_ONLY
	},
	{
		value: AdminConsolePermissions.ADMIN_HEALTH_VIEW,
		label: 'View system health',
		group: 'ADMINISTRATION',
		description: 'Read the health page, its history and the database storage of the installation (operator only).',
		defaultFor: SUPER_ADMIN_ONLY
	},
	{
		value: AdminConsolePermissions.ADMIN_HEALTH_MANAGE,
		label: 'Manage health thresholds',
		group: 'ADMINISTRATION',
		description: 'Set the health thresholds and their recipients, and read the alerts (operator only).',
		defaultFor: SUPER_ADMIN_ONLY
	},
	{
		value: AdminConsolePermissions.ADMIN_OPERATIONS_RUN,
		label: 'Run maintenance operations',
		group: 'ADMINISTRATION',
		description:
			'Run the catalogue operations, table maintenance and profiler sessions of the installation (operator only).',
		defaultFor: SUPER_ADMIN_ONLY
	}
];
