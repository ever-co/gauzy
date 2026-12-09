import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * The permission values this plugin declares.
 *
 * The platform's permission catalogue is a closed enumeration this package must not edit: a contributed value is
 * unioned into it at bootstrap, so a guard reads it as an ordinary string.
 */
export const ReportBuilderPermission = {
	REPORT_DEFINITION_VIEW: 'REPORT_DEFINITION_VIEW',
	REPORT_DEFINITION_CREATE: 'REPORT_DEFINITION_CREATE',
	REPORT_DEFINITION_SHARE: 'REPORT_DEFINITION_SHARE',
	REPORT_DEFINITION_MANAGE: 'REPORT_DEFINITION_MANAGE',
	REPORT_MEASURE_MANAGE: 'REPORT_MEASURE_MANAGE',
	REPORT_SCHEDULE_MANAGE: 'REPORT_SCHEDULE_MANAGE',
	REPORT_SCHEDULE_EXTERNAL: 'REPORT_SCHEDULE_EXTERNAL',
	REPORT_EXPORT: 'REPORT_EXPORT',
	REPORT_RUN_ADMIN: 'REPORT_RUN_ADMIN',
	DASHBOARD_SHARE: 'DASHBOARD_SHARE'
} as const;

/**
 * A declared value in the shape the guard reads its metadata in.
 *
 * @param key A key of {@link ReportBuilderPermission}.
 * @returns The value, as the platform permission enum.
 */
export function reportBuilderPermission(key: keyof typeof ReportBuilderPermission): PermissionsEnum {
	return ReportBuilderPermission[key] as unknown as PermissionsEnum;
}

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const MANAGERS: string[] = [...ADMINISTRATORS, RolesEnum.MANAGER];
const AUTHORS: string[] = [...MANAGERS, RolesEnum.EMPLOYEE];
const READERS: string[] = [...AUTHORS, RolesEnum.DATA_ENTRY, RolesEnum.VIEWER];

/**
 * The permission catalogue entries this plugin contributes. A `defaultFor` role receives the permission when the seed
 * provisions a tenant; the roles of an existing tenant receive it through the plugin's grant step
 * (`SeedReportBuilderRolePermissions1791000037995`), since the permission reload adds the platform's own permissions
 * only. Sending reports to addresses outside the tenant is granted to no role: an administrator grants it deliberately.
 */
export const REPORT_BUILDER_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: ReportBuilderPermission.REPORT_DEFINITION_VIEW,
		label: 'View report definitions',
		group: 'GENERAL',
		description: 'Open the report catalogue and run the definitions the reader may see, with their own access.',
		defaultFor: READERS
	},
	{
		value: ReportBuilderPermission.REPORT_DEFINITION_CREATE,
		label: 'Create report definitions',
		group: 'GENERAL',
		description: 'Build, save and clone report definitions, and preview an unsaved one.',
		defaultFor: AUTHORS
	},
	{
		value: ReportBuilderPermission.REPORT_DEFINITION_SHARE,
		label: 'Share report definitions',
		group: 'GENERAL',
		description: 'Share an own report definition with people and teams, for reading or editing.',
		defaultFor: MANAGERS
	},
	{
		value: ReportBuilderPermission.REPORT_DEFINITION_MANAGE,
		label: 'Manage report definitions',
		group: 'ADMINISTRATION',
		description:
			'Edit and delete any report definition, share with roles or the whole organization, set role home dashboards, manage snapshots and read the report access log.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: ReportBuilderPermission.REPORT_MEASURE_MANAGE,
		label: 'Manage report measures',
		group: 'ADMINISTRATION',
		description: 'Add, change, certify and remove the measures and bucketed dimensions of a dataset.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: ReportBuilderPermission.REPORT_SCHEDULE_MANAGE,
		label: 'Schedule reports',
		group: 'GENERAL',
		description: 'Schedule report packs to people, teams and roles, pause and resume them, and send a test.',
		defaultFor: MANAGERS
	},
	{
		value: ReportBuilderPermission.REPORT_SCHEDULE_EXTERNAL,
		label: 'Schedule reports to outside addresses',
		group: 'ADMINISTRATION',
		description:
			'Send scheduled reports to email addresses outside the tenant, computed with the access of the schedule owner.',
		defaultFor: []
	},
	{
		value: ReportBuilderPermission.REPORT_EXPORT,
		label: 'Export reports',
		group: 'GENERAL',
		description: 'Export a report result as CSV, XLSX, PDF or JSON, and a card as an image.',
		defaultFor: AUTHORS
	},
	{
		value: ReportBuilderPermission.REPORT_RUN_ADMIN,
		label: 'Administer report runs',
		group: 'ADMINISTRATION',
		description:
			'See and cancel the background runs and schedule runs of every user, and open the Administration dashboard.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: ReportBuilderPermission.DASHBOARD_SHARE,
		label: 'Share dashboards',
		group: 'GENERAL',
		description: 'Share a dashboard with people and teams; each reader sees each card with their own access.',
		defaultFor: MANAGERS
	}
];
