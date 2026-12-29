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

/**
 * The permissions the plugin adds. The platform's own `TIME_OFF_*` and `TIME_OFF_POLICY_*` keys keep governing what
 * they govern today, and the platform grants them itself, the policy keys to administrators.
 */
export const TimeOffPoliciesPermissions = {
	TIME_OFF_REQUEST_OWN: permission('TIME_OFF_REQUEST_OWN'),
	TIME_OFF_APPROVE: permission('TIME_OFF_APPROVE'),
	TIME_OFF_ALLOCATE: permission('TIME_OFF_ALLOCATE'),
	TIME_OFF_ENCASH: permission('TIME_OFF_ENCASH'),
	TIME_OFF_BACKDATE: permission('TIME_OFF_BACKDATE'),
	TIME_OFF_BLOCK_OVERRIDE: permission('TIME_OFF_BLOCK_OVERRIDE'),
	TIME_OFF_CALENDAR_VIEW: permission('TIME_OFF_CALENDAR_VIEW'),
	TIME_OFF_HOLIDAYS_EDIT: permission('TIME_OFF_HOLIDAYS_EDIT'),
	TIME_OFF_REPORTS_VIEW: permission('TIME_OFF_REPORTS_VIEW')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
/** What a manager reads in the reports stays limited to the people who report to them. */
const MANAGERS: string[] = [...ADMINISTRATORS, RolesEnum.MANAGER];
const EMPLOYEES: string[] = [...MANAGERS, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when a tenant is
 * provisioned, by the seed or by sign-up. The permission reload that runs on upgrade grants the platform's own
 * catalogue only, so a tenant that exists when this package's migrations run receives these keys from their grant
 * step.
 */
export const TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_REQUEST_OWN,
		label: 'Request own time off',
		group: 'GENERAL',
		description: 'File, edit and withdraw the own time-off requests and claim time off for work on days off.',
		defaultFor: EMPLOYEES
	},
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_APPROVE,
		label: 'Approve time off',
		group: 'GENERAL',
		description: 'Approve and deny time-off requests and claims without being the approver they are routed to.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_ALLOCATE,
		label: 'Allocate time off',
		group: 'ADMINISTRATION',
		description: 'Assign policies to employees, grant and adjust balances, and run and release accruals.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_ENCASH,
		label: 'Encash time off',
		group: 'ADMINISTRATION',
		description: 'Turn days of a balance into pay, and confirm and cancel encashments.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_BACKDATE,
		label: 'Backdate time off',
		group: 'GENERAL',
		description: 'File time off further in the past than the organization allows.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_BLOCK_OVERRIDE,
		label: 'Approve time off in block periods',
		group: 'GENERAL',
		description: 'Approve a request inside a block period without being one of its allowed approvers.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_CALENDAR_VIEW,
		label: 'View the time-off calendar of the organization',
		group: 'GENERAL',
		description: 'See who is off across the whole organization, not only in the own team.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_HOLIDAYS_EDIT,
		label: 'Edit holiday calendars',
		group: 'GENERAL',
		description: 'Maintain holiday calendars and their holidays, import holidays and assign the calendars.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: TimeOffPoliciesPermissions.TIME_OFF_REPORTS_VIEW,
		label: 'View time-off reports',
		group: 'GENERAL',
		description: 'Read the time-off reports, the absence figures and the time off handed to payroll.',
		defaultFor: MANAGERS
	}
];
