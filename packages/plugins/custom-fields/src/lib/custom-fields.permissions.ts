import { CUSTOM_FIELD_PERMISSIONS, CustomFieldPermission, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * The permissions the plugin's routes are guarded with.
 *
 * The platform's permission catalogue is a closed enumeration this package must not edit: a contributed value is
 * unioned into it at bootstrap, so it is an ordinary string by the time a guard reads it.
 */
export const CustomFieldsPermissions = CUSTOM_FIELD_PERMISSIONS as unknown as Readonly<
	Record<CustomFieldPermission, PermissionsEnum>
>;

const SUPER_ADMINS: RolesEnum[] = [RolesEnum.SUPER_ADMIN];
const ADMINISTRATORS: RolesEnum[] = [...SUPER_ADMINS, RolesEnum.ADMIN];
const ADMINISTRATORS_AND_MANAGERS: RolesEnum[] = [...ADMINISTRATORS, RolesEnum.MANAGER];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when a tenant is
 * provisioned; an existing tenant receives it from the grant step that ships with the first route reading it.
 */
export const CUSTOM_FIELDS_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: CustomFieldsPermissions.CUSTOM_FIELDS_MANAGE,
		label: 'Manage custom fields',
		group: 'ADMINISTRATION',
		description: 'Add, change, publish and retire custom fields and their rules, and adjust standard fields.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: CustomFieldsPermissions.FORM_LAYOUTS_MANAGE,
		label: 'Manage form layouts',
		group: 'ADMINISTRATION',
		description: 'Arrange the forms of a record type by role, device and condition, and publish them.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: CustomFieldsPermissions.FORM_ACTIONS_MANAGE,
		label: 'Manage form actions',
		group: 'ADMINISTRATION',
		description: 'Add buttons to the records of a type and set what they do and who may press them.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: CustomFieldsPermissions.CUSTOM_RECORD_TYPES_MANAGE,
		label: 'Manage custom record types',
		group: 'ADMINISTRATION',
		description: 'Create record types and set their numbering, menu entry and access by role.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: CustomFieldsPermissions.CUSTOMIZATION_PACKAGES_MANAGE,
		label: 'Manage customization packages',
		group: 'ADMINISTRATION',
		description: 'Export customizations to a file, import one after a preview, and undo an import.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: CustomFieldsPermissions.CUSTOM_FIELD_HISTORY_VIEW,
		label: 'View custom field history',
		group: 'GENERAL',
		description: 'See who changed a custom value, when, and from what to what.',
		defaultFor: ADMINISTRATORS_AND_MANAGERS
	},
	{
		value: CustomFieldsPermissions.RECORD_TEMPLATES_SHARE,
		label: 'Share record templates',
		group: 'GENERAL',
		description: 'Offer a record template to everyone who may create records of its type.',
		defaultFor: ADMINISTRATORS_AND_MANAGERS
	},
	{
		value: CustomFieldsPermissions.CUSTOM_FIELD_SCRIPTS_MANAGE,
		label: 'Manage field scripts',
		group: 'ADMINISTRATION',
		description: 'Write and run scripts in computed fields, on a self-hosted installation that allows scripts.',
		defaultFor: SUPER_ADMINS
	}
];
