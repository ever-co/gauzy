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
export const PayrollPermissions = {
	PAYROLL_SETUP_VIEW: permission('PAYROLL_SETUP_VIEW'),
	PAYROLL_SETUP_EDIT: permission('PAYROLL_SETUP_EDIT'),
	PAYROLL_ASSIGNMENTS_VIEW: permission('PAYROLL_ASSIGNMENTS_VIEW'),
	PAYROLL_ASSIGNMENTS_EDIT: permission('PAYROLL_ASSIGNMENTS_EDIT'),
	PAYROLL_DECLARATIONS_REVIEW: permission('PAYROLL_DECLARATIONS_REVIEW'),
	PAYROLL_SELF_SERVICE: permission('PAYROLL_SELF_SERVICE')
} as const;

/** What a person is paid stays with administrators until a tenant grants it further; managers get nothing. */
const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const EVERY_PAID_PERSON: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when the seed
 * provisions a tenant. The permission reload that runs on upgrade and the provisioning of a tenant created through
 * the API grant only the platform's own catalogue, so a tenant that exists when this package's migrations run
 * receives these keys from their grant step. The core `ORG_PAYROLL_VIEW`, `ORG_PAYROLL_EDIT` and
 * `ORG_PAYROLL_APPROVE` keep governing the payroll run register as today.
 */
export const PAYROLL_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: PayrollPermissions.PAYROLL_SETUP_VIEW,
		label: 'View payroll setup',
		group: 'ADMINISTRATION',
		description: 'Read pay elements, structures, pay groups, calendars, tax tables and the payroll settings.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PayrollPermissions.PAYROLL_SETUP_EDIT,
		label: 'Edit payroll setup',
		group: 'ADMINISTRATION',
		description: 'Change pay elements, structures, pay groups, calendars, tax tables and the payroll settings.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PayrollPermissions.PAYROLL_ASSIGNMENTS_VIEW,
		label: 'View what employees are paid',
		group: 'ADMINISTRATION',
		description: 'Read the pay structure, the base pay, the cost and the opening balances of each employee.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PayrollPermissions.PAYROLL_ASSIGNMENTS_EDIT,
		label: 'Edit what employees are paid',
		group: 'ADMINISTRATION',
		description: 'Assign pay structures and base pay, confirm proposals and enter opening balances.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PayrollPermissions.PAYROLL_DECLARATIONS_REVIEW,
		label: 'Review tax declarations',
		group: 'ADMINISTRATION',
		description: 'Read and review the declarations, proofs, other income and benefit choices of employees.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: PayrollPermissions.PAYROLL_SELF_SERVICE,
		label: 'Use payroll self-service',
		group: 'GENERAL',
		description: 'Keep your own tax declarations, proofs, tax choice and benefit choices.',
		defaultFor: EVERY_PAID_PERSON
	}
];
