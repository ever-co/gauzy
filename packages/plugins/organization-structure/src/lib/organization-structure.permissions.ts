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
export const OrganizationStructurePermissions = {
	ORGANIZATION_STRUCTURE_VIEW: permission('ORGANIZATION_STRUCTURE_VIEW'),
	ORGANIZATION_STRUCTURE_EDIT: permission('ORGANIZATION_STRUCTURE_EDIT'),
	ORGANIZATION_DEFAULTS_EDIT: permission('ORGANIZATION_DEFAULTS_EDIT'),
	ORGANIZATION_SHARING_EDIT: permission('ORGANIZATION_SHARING_EDIT'),
	ORGANIZATION_SETUP_RUN: permission('ORGANIZATION_SETUP_RUN'),
	ORGANIZATION_DEMO_DATA_MANAGE: permission('ORGANIZATION_DEMO_DATA_MANAGE'),
	ORGANIZATION_TRANSACTIONS_DELETE: permission('ORGANIZATION_TRANSACTIONS_DELETE'),
	ORGANIZATION_SANDBOX_MANAGE: permission('ORGANIZATION_SANDBOX_MANAGE'),
	SHAREHOLDER_REGISTER_VIEW: permission('SHAREHOLDER_REGISTER_VIEW'),
	SHAREHOLDER_REGISTER_EDIT: permission('SHAREHOLDER_REGISTER_EDIT'),
	SHARE_TRANSACTIONS_CONFIRM: permission('SHARE_TRANSACTIONS_CONFIRM')
} as const;

/** Deleting an organization's transactions stays with super administrators until a tenant grants it further. */
const SUPER_ADMINS: string[] = [RolesEnum.SUPER_ADMIN];
const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const STRUCTURE_READERS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER, RolesEnum.VIEWER];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when the seed
 * provisions a tenant. The permission reload that runs on upgrade and the provisioning of a tenant created through
 * the API grant only the platform's own catalogue, so those tenants receive these keys from the grant step that
 * ships with the first route reading them. The core `ALL_ORG_VIEW` and `ALL_ORG_EDIT` keep governing the
 * organization routes as today.
 */
export const ORGANIZATION_STRUCTURE_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: OrganizationStructurePermissions.ORGANIZATION_STRUCTURE_VIEW,
		label: 'View organization structure',
		group: 'GENERAL',
		description: 'Read company profiles, the organization tree, defaults, shared records and the overview.',
		defaultFor: STRUCTURE_READERS
	},
	{
		value: OrganizationStructurePermissions.ORGANIZATION_STRUCTURE_EDIT,
		label: 'Edit organization structure',
		group: 'ADMINISTRATION',
		description: 'Edit company profiles and addresses, mark groups, move organizations and set pair policies.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: OrganizationStructurePermissions.ORGANIZATION_DEFAULTS_EDIT,
		label: 'Edit organization defaults',
		group: 'ADMINISTRATION',
		description: 'Set the defaults of an organization, enforce group defaults, keep rates and sales targets.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: OrganizationStructurePermissions.ORGANIZATION_SHARING_EDIT,
		label: 'Share records across organizations',
		group: 'ADMINISTRATION',
		description: 'Share master records with other organizations and set how new records are shared.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: OrganizationStructurePermissions.ORGANIZATION_SETUP_RUN,
		label: 'Run the organization setup assistant',
		group: 'ADMINISTRATION',
		description: 'Open the setup assistant, apply its steps, copy a setup and save setup templates.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: OrganizationStructurePermissions.ORGANIZATION_DEMO_DATA_MANAGE,
		label: 'Manage demo data',
		group: 'ADMINISTRATION',
		description: 'Create demo organizations, add sample data and remove it again.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: OrganizationStructurePermissions.ORGANIZATION_TRANSACTIONS_DELETE,
		label: "Delete an organization's transactions",
		group: 'ADMINISTRATION',
		description: "Run the dry run and the deletion of an organization's transactions, and download its archive.",
		defaultFor: SUPER_ADMINS
	},
	{
		value: OrganizationStructurePermissions.ORGANIZATION_SANDBOX_MANAGE,
		label: 'Manage sandbox copies',
		group: 'ADMINISTRATION',
		description: 'Create, reset and remove sandbox copies of an organization and invite people to them.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: OrganizationStructurePermissions.SHAREHOLDER_REGISTER_VIEW,
		label: 'View the shareholder register',
		group: 'GENERAL',
		description: 'Read share classes, shareholders, share transactions, movements, holdings and certificates.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: OrganizationStructurePermissions.SHAREHOLDER_REGISTER_EDIT,
		label: 'Edit the shareholder register',
		group: 'ADMINISTRATION',
		description: 'Keep share classes and shareholders, and draft share transactions.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: OrganizationStructurePermissions.SHARE_TRANSACTIONS_CONFIRM,
		label: 'Confirm share transactions',
		group: 'ADMINISTRATION',
		description: 'Confirm and cancel share transactions, which change the holdings.',
		defaultFor: ADMINISTRATORS
	}
];
