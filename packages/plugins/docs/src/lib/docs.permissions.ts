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

/** The permissions of the drive. They come on top of the `DOCS_*` permissions, which stay the platform's own. */
export const DrivePermissions = {
	/** Create public links and share with people outside the organization. */
	DRIVE_LINK_CREATE: permission('DRIVE_LINK_CREATE'),
	/** Set the organization's drive policies and quotas. */
	DRIVE_SETTINGS_MANAGE: permission('DRIVE_SETTINGS_MANAGE'),
	/** Define retention labels and put them on items. */
	DRIVE_RETENTION_MANAGE: permission('DRIVE_RETENTION_MANAGE'),
	/** Mount the drive as a network drive. */
	DRIVE_WEBDAV_USE: permission('DRIVE_WEBDAV_USE')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const MANAGERS: string[] = [...ADMINISTRATORS, RolesEnum.MANAGER];
const EMPLOYEES: string[] = [...MANAGERS, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A tenant provisioned from now on gives each permission to the roles
 * its `defaultFor` names. The permission reload that runs on upgrade grants only the platform's own catalogue, so the
 * tenants that exist receive these from the plugin's grant step (`SeedDriveRolePermissions`).
 */
export const DOCS_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: DrivePermissions.DRIVE_LINK_CREATE,
		label: 'Create public links',
		group: 'ADMINISTRATION',
		description: 'Create public links to files, folders and pages, and share them with people outside.',
		defaultFor: MANAGERS
	},
	{
		value: DrivePermissions.DRIVE_SETTINGS_MANAGE,
		label: 'Manage drive settings',
		group: 'ADMINISTRATION',
		description: 'Set the policies for links, trash, versions and the network drive, and the storage quotas.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: DrivePermissions.DRIVE_RETENTION_MANAGE,
		label: 'Manage retention labels',
		group: 'ADMINISTRATION',
		description: 'Define how long files are kept and what happens at the end, and label files and folders.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: DrivePermissions.DRIVE_WEBDAV_USE,
		label: 'Use the network drive',
		group: 'GENERAL',
		description: 'Mount own, shared and team files as a network drive with a personal API token.',
		defaultFor: EMPLOYEES
	}
];
