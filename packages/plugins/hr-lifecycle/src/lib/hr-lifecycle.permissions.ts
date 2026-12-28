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
 * The permissions the plugin's routes are guarded with. The two personal-data keys and the two bank-details keys also
 * guard the sensitive columns themselves, through `@VisibleWith`. Employment contracts keep the platform's
 * `ORG_CONTRACT_EDIT`.
 */
export const HrLifecyclePermissions = {
	HR_RECORDS_VIEW: permission('HR_RECORDS_VIEW'),
	HR_RECORDS_EDIT: permission('HR_RECORDS_EDIT'),
	HR_PERSONAL_DATA_VIEW: permission('HR_PERSONAL_DATA_VIEW'),
	HR_PERSONAL_DATA_EDIT: permission('HR_PERSONAL_DATA_EDIT'),
	HR_BANK_DETAILS_VIEW: permission('HR_BANK_DETAILS_VIEW'),
	HR_BANK_DETAILS_EDIT: permission('HR_BANK_DETAILS_EDIT'),
	HR_EVENTS_EDIT: permission('HR_EVENTS_EDIT'),
	HR_LIFECYCLE_MANAGE: permission('HR_LIFECYCLE_MANAGE'),
	HR_DOCUMENTS_MANAGE: permission('HR_DOCUMENTS_MANAGE'),
	HR_GRIEVANCES_INVESTIGATE: permission('HR_GRIEVANCES_INVESTIGATE'),
	HR_SETTLEMENTS_EDIT: permission('HR_SETTLEMENTS_EDIT'),
	HR_SETTLEMENTS_CONFIRM: permission('HR_SETTLEMENTS_CONFIRM'),
	HR_ORG_CHART_VIEW: permission('HR_ORG_CHART_VIEW'),
	HR_REORG_PLAN: permission('HR_REORG_PLAN'),
	HR_REPORTS_VIEW: permission('HR_REPORTS_VIEW'),
	HR_SETTINGS_EDIT: permission('HR_SETTINGS_EDIT'),
	HR_ACCESS_LOG_VIEW: permission('HR_ACCESS_LOG_VIEW'),
	HR_SELF_SERVICE: permission('HR_SELF_SERVICE')
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
/** What a manager reads stays limited to the people who report to them. */
const MANAGERS: string[] = [...ADMINISTRATORS, RolesEnum.MANAGER];
const EMPLOYEES: string[] = [...MANAGERS, RolesEnum.EMPLOYEE];

/**
 * The catalogue entries this plugin contributes. A `defaultFor` role receives the permission when the seed
 * provisions a tenant. The permission reload that runs on upgrade and the provisioning of a tenant created through
 * the API grant only the platform's own catalogue, so a tenant that exists when this package's migrations run
 * receives these keys from their grant step.
 */
export const HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: HrLifecyclePermissions.HR_RECORDS_VIEW,
		label: 'View HR records',
		group: 'ADMINISTRATION',
		description:
			'Read the HR record of employees: placement, branch, dates, history, groups, approvers and skills.',
		defaultFor: MANAGERS
	},
	{
		value: HrLifecyclePermissions.HR_RECORDS_EDIT,
		label: 'Edit HR records',
		group: 'ADMINISTRATION',
		description: 'Edit placements, HR dates, reporting lines, external identifiers, approvers and skill ratings.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_PERSONAL_DATA_VIEW,
		label: 'View personal data of employees',
		group: 'ADMINISTRATION',
		description:
			'Read personal, identity and health data of employees: legal names, birth dates, contacts, education and earlier jobs.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_PERSONAL_DATA_EDIT,
		label: 'Edit personal data of employees',
		group: 'ADMINISTRATION',
		description: 'Change the personal, identity and health data of employees.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_BANK_DETAILS_VIEW,
		label: 'View how employees are paid',
		group: 'ADMINISTRATION',
		description: 'Read the payment method and the masked pay accounts of employees.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_BANK_DETAILS_EDIT,
		label: 'Edit how employees are paid',
		group: 'ADMINISTRATION',
		description: 'Change the payment method and the pay accounts of employees, and confirm their own changes.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_EVENTS_EDIT,
		label: 'Record HR events',
		group: 'ADMINISTRATION',
		description: 'Record, confirm and cancel transfers, promotions, suspensions and other dated events.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_LIFECYCLE_MANAGE,
		label: 'Manage onboarding and separation',
		group: 'ADMINISTRATION',
		description: 'Maintain templates, run onboarding and separation, and hold exit interviews.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_DOCUMENTS_MANAGE,
		label: 'Manage HR documents',
		group: 'ADMINISTRATION',
		description: 'Maintain document types, verify documents of employees, print HR letters and request signatures.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_GRIEVANCES_INVESTIGATE,
		label: 'Investigate grievances',
		group: 'ADMINISTRATION',
		description: 'Read, assign, resolve and dismiss the grievances employees raise.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_SETTLEMENTS_EDIT,
		label: 'Edit final settlements',
		group: 'ADMINISTRATION',
		description: 'Open the final settlement of a leaver and settle its lines.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_SETTLEMENTS_CONFIRM,
		label: 'Confirm final settlements',
		group: 'ADMINISTRATION',
		description: 'Confirm a settled final settlement, which hands its net amount over for payment.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_ORG_CHART_VIEW,
		label: 'View the organization chart',
		group: 'GENERAL',
		description: 'Browse the organization chart of people, departments and vacancies.',
		defaultFor: MANAGERS
	},
	{
		value: HrLifecyclePermissions.HR_REORG_PLAN,
		label: 'Plan reorganizations',
		group: 'ADMINISTRATION',
		description: 'Build reorganization scenarios, compare them with today and apply them as dated transfers.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_REPORTS_VIEW,
		label: 'View HR reports',
		group: 'GENERAL',
		description: 'Read the HR reports, the HR dashboard and its figures.',
		defaultFor: MANAGERS
	},
	{
		value: HrLifecyclePermissions.HR_SETTINGS_EDIT,
		label: 'Edit HR settings',
		group: 'ADMINISTRATION',
		description: 'Maintain branches, employee groups, department structure, levels, types and the HR settings.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_ACCESS_LOG_VIEW,
		label: 'View who read personal data',
		group: 'ADMINISTRATION',
		description: 'Read the log of who read the sensitive data of which employee.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: HrLifecyclePermissions.HR_SELF_SERVICE,
		label: 'Use HR self-service',
		group: 'GENERAL',
		description: 'Read the own HR record, edit the own details, resign, sign and raise a grievance.',
		defaultFor: EMPLOYEES
	}
];
