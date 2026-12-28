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
export const ShiftsPermissions = {
	SHIFTS_VIEW: permission('SHIFTS_VIEW'),
	SHIFTS_TEMPLATES_EDIT: permission('SHIFTS_TEMPLATES_EDIT'),
	SHIFTS_ROSTER_EDIT: permission('SHIFTS_ROSTER_EDIT'),
	SHIFTS_ROSTER_PUBLISH: permission('SHIFTS_ROSTER_PUBLISH'),
	SHIFTS_REQUESTS_APPROVE: permission('SHIFTS_REQUESTS_APPROVE'),
	SHIFTS_MARKETPLACE_USE: permission('SHIFTS_MARKETPLACE_USE'),
	SHIFTS_DEMAND_EDIT: permission('SHIFTS_DEMAND_EDIT')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const MANAGERS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER];
const EMPLOYEES: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when the seed
 * provisions a tenant. The permission reload that runs on upgrade and the provisioning of a tenant created through
 * the API grant only the platform's own catalogue, so an existing tenant receives these keys from the grant step of
 * the migration that ships with the first route that checks them.
 *
 * What a manager plans and decides is narrowed to their own reports and teams by the routes, not by the permission.
 */
export const SHIFTS_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: ShiftsPermissions.SHIFTS_VIEW,
		label: 'View shifts',
		group: 'GENERAL',
		description: 'Read the roster, shift templates, patterns, open shifts, requests and trades.',
		defaultFor: MANAGERS
	},
	{
		value: ShiftsPermissions.SHIFTS_TEMPLATES_EDIT,
		label: 'Edit shift templates and rules',
		group: 'ADMINISTRATION',
		description: 'Keep shift templates, default templates, repeating patterns and working-time rules.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: ShiftsPermissions.SHIFTS_ROSTER_EDIT,
		label: 'Edit the roster',
		group: 'ADMINISTRATION',
		description: 'Assign, move and swap shifts, publish open shifts and take over proposed rosters as drafts.',
		defaultFor: MANAGERS
	},
	{
		value: ShiftsPermissions.SHIFTS_ROSTER_PUBLISH,
		label: 'Publish the roster',
		group: 'ADMINISTRATION',
		description: 'Publish draft shifts to employees and override a blocking working-time rule with a reason.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: ShiftsPermissions.SHIFTS_REQUESTS_APPROVE,
		label: 'Approve shift requests and trades',
		group: 'ADMINISTRATION',
		description: 'Decide requests for another shift, pickups, offers and swaps.',
		defaultFor: MANAGERS
	},
	{
		value: ShiftsPermissions.SHIFTS_MARKETPLACE_USE,
		label: 'Pick up, offer and swap shifts',
		group: 'GENERAL',
		description: 'Take open shifts, offer own shifts to colleagues and propose swaps.',
		defaultFor: EMPLOYEES
	},
	{
		value: ShiftsPermissions.SHIFTS_DEMAND_EDIT,
		label: 'Edit staffing targets and demand',
		group: 'ADMINISTRATION',
		description: 'Set how many people a location needs, run demand forecasts and accept them into the targets.',
		defaultFor: ADMINISTRATORS
	}
];
