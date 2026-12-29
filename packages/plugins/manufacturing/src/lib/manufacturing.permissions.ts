import { PermissionsEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * Presents a permission of this plugin as a platform permission. The platform's catalogue takes the value in when the
 * plugin is registered; the string is the same in both places.
 *
 * @param value The permission value.
 * @returns The value, as the platform permission enum.
 */
function permission(value: string): PermissionsEnum {
	return value as unknown as PermissionsEnum;
}

/** The permissions the routes of the manufacturing structures are guarded with. */
export const ManufacturingPermissions = {
	/** Read structures, operations, routings, where an item is used and the reports. */
	MANUFACTURING_STRUCTURES_VIEW: permission('MANUFACTURING_STRUCTURES_VIEW'),
	/** Create and edit drafts, operations and routings, and write change requests. */
	MANUFACTURING_STRUCTURES_EDIT: permission('MANUFACTURING_STRUCTURES_EDIT'),
	/** Release, retire, replace and publish structures, and choose the default of an item. */
	MANUFACTURING_STRUCTURES_RELEASE: permission('MANUFACTURING_STRUCTURES_RELEASE'),
	/** Update the cost of one structure or of all of them. */
	MANUFACTURING_STRUCTURES_COST: permission('MANUFACTURING_STRUCTURES_COST'),
	/** See rates, amounts and costs, which are left out of every answer otherwise. */
	MANUFACTURING_COSTS_VIEW: permission('MANUFACTURING_COSTS_VIEW'),
	/** Read designs. */
	MANUFACTURING_DESIGNS_VIEW: permission('MANUFACTURING_DESIGNS_VIEW'),
	/** Create, import, confirm, revise and build designs. */
	MANUFACTURING_DESIGNS_EDIT: permission('MANUFACTURING_DESIGNS_EDIT'),
	/** Change the organization's manufacturing settings. */
	MANUFACTURING_SETTINGS_EDIT: permission('MANUFACTURING_SETTINGS_EDIT')
} as const;

const ADMINISTRATORS = ['SUPER_ADMIN', 'ADMIN'];
const MANAGERS = [...ADMINISTRATORS, 'MANAGER'];

/**
 * The permissions this plugin contributes to the platform's role model. The roles of a new tenant get what
 * `defaultFor` names; the roles of a tenant that exists when the plugin arrives get it from the grant step of its
 * migrations, which leaves what a tenant administrator decided as it is.
 */
export const MANUFACTURING_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: 'MANUFACTURING_STRUCTURES_VIEW',
		label: 'View bills of materials',
		group: 'GENERAL',
		description: 'Read bills of materials, operations and routings, where an item is used and their reports.',
		defaultFor: MANAGERS
	},
	{
		value: 'MANUFACTURING_STRUCTURES_EDIT',
		label: 'Edit bills of materials',
		group: 'GENERAL',
		description: 'Create and edit draft bills of materials, operations and routings, and request changes.',
		defaultFor: MANAGERS
	},
	{
		value: 'MANUFACTURING_STRUCTURES_RELEASE',
		label: 'Release bills of materials',
		group: 'ADMINISTRATION',
		description: 'Release, retire, replace and publish bills of materials, and choose the default of an item.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'MANUFACTURING_STRUCTURES_COST',
		label: 'Update manufacturing costs',
		group: 'ADMINISTRATION',
		description: 'Update the cost of one bill of materials and its parents, or of all of them.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'MANUFACTURING_COSTS_VIEW',
		label: 'View manufacturing costs',
		group: 'GENERAL',
		description: 'See the rates, amounts and costs of bills of materials and operations.',
		defaultFor: MANAGERS
	},
	{
		value: 'MANUFACTURING_DESIGNS_VIEW',
		label: 'View product designs',
		group: 'GENERAL',
		description: 'Read product designs, their parts and their revisions.',
		defaultFor: MANAGERS
	},
	{
		value: 'MANUFACTURING_DESIGNS_EDIT',
		label: 'Edit product designs',
		group: 'GENERAL',
		description: 'Create, import, confirm and revise product designs, and build bills of materials from them.',
		defaultFor: MANAGERS
	},
	{
		value: 'MANUFACTURING_SETTINGS_EDIT',
		label: 'Edit manufacturing settings',
		group: 'ADMINISTRATION',
		description: 'Set the manufacturing defaults, change control, cost refresh and numbering of the organization.',
		defaultFor: ADMINISTRATORS
	}
];
