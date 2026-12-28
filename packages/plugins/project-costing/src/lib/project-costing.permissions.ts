import { PermissionsEnum, PROJECT_COSTING_PERMISSIONS, ProjectCostingPermission, RolesEnum } from '@gauzy/contracts';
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
function permission(value: ProjectCostingPermission): PermissionsEnum {
	return value as unknown as PermissionsEnum;
}

const KEYS = PROJECT_COSTING_PERMISSIONS;

/**
 * The permissions the plugin's routes are guarded with. The existing project, task, timer and timesheet permissions
 * stay as they are.
 */
export const ProjectCostingPermissions = {
	PROJECT_COSTING_SETTINGS_EDIT: permission(KEYS.PROJECT_COSTING_SETTINGS_EDIT),
	PROJECT_TYPES_EDIT: permission(KEYS.PROJECT_TYPES_EDIT),
	PROJECT_TEMPLATES_EDIT: permission(KEYS.PROJECT_TEMPLATES_EDIT),
	PROJECT_ACTIVITY_TYPES_EDIT: permission(KEYS.PROJECT_ACTIVITY_TYPES_EDIT),
	PROJECT_RATES_VIEW: permission(KEYS.PROJECT_RATES_VIEW),
	PROJECT_RATES_EDIT: permission(KEYS.PROJECT_RATES_EDIT),
	PROJECT_COSTS_VIEW: permission(KEYS.PROJECT_COSTS_VIEW),
	PROJECT_BILLING_HOURS_EDIT: permission(KEYS.PROJECT_BILLING_HOURS_EDIT),
	PROJECT_TIMESHEETS_REOPEN: permission(KEYS.PROJECT_TIMESHEETS_REOPEN),
	PROJECT_BUDGETS_VIEW: permission(KEYS.PROJECT_BUDGETS_VIEW),
	PROJECT_BUDGETS_EDIT: permission(KEYS.PROJECT_BUDGETS_EDIT),
	PROJECT_BUDGETS_APPROVE: permission(KEYS.PROJECT_BUDGETS_APPROVE),
	PROJECT_BILLING_PLAN_EDIT: permission(KEYS.PROJECT_BILLING_PLAN_EDIT),
	PROJECT_ALLOCATIONS_VIEW: permission(KEYS.PROJECT_ALLOCATIONS_VIEW),
	PROJECT_ALLOCATIONS_EDIT: permission(KEYS.PROJECT_ALLOCATIONS_EDIT),
	PROJECT_UPDATES_MANAGE: permission(KEYS.PROJECT_UPDATES_MANAGE),
	PROJECT_COSTING_REPORTS_VIEW: permission(KEYS.PROJECT_COSTING_REPORTS_VIEW)
} as const;

const ADMINISTRATORS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];
const ADMINISTRATORS_AND_MANAGERS: string[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.MANAGER];

/** One permission of the project work itself, granted to administrators. */
function forAdministrators(value: PermissionsEnum, label: string, description: string): PluginPermissionContribution {
	return { value, label, group: 'GENERAL', description, defaultFor: ADMINISTRATORS };
}

/** One permission to read planning figures, granted to managers as well. */
function forManagers(value: PermissionsEnum, label: string, description: string): PluginPermissionContribution {
	return { value, label, group: 'GENERAL', description, defaultFor: ADMINISTRATORS_AND_MANAGERS };
}

/**
 * The catalogue entries this plugin contributes. Rates, costs, billing and every change stay with administrators;
 * managers read budgets, allocations and reports; employees get none. A `defaultFor` role receives the permission
 * when a tenant is provisioned; an existing tenant receives it from the grant step that ships with the first route
 * reading it.
 */
export const PROJECT_COSTING_PERMISSION_CONTRIBUTIONS: PluginPermissionContribution[] = [
	{
		value: ProjectCostingPermissions.PROJECT_COSTING_SETTINGS_EDIT,
		label: 'Edit project costing settings',
		group: 'ADMINISTRATION',
		description: 'Set how time is costed and approved, how budgets are watched and how projects are planned.',
		defaultFor: ADMINISTRATORS
	},
	forAdministrators(
		ProjectCostingPermissions.PROJECT_TYPES_EDIT,
		'Edit project types',
		'Add, change and retire the types of project and what a new project of each starts with.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_TEMPLATES_EDIT,
		'Edit project templates',
		'Add and change project templates, and save a project as a template.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_ACTIVITY_TYPES_EDIT,
		'Edit activity types',
		'Add, change and retire the activity types time is recorded under.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_RATES_VIEW,
		'View rate cards',
		'See the cost, bill and pay rates of rate cards and activity types.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_RATES_EDIT,
		'Edit rate cards',
		'Add and change the rates of rate cards and activity types.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_COSTS_VIEW,
		'View project costs',
		'See what time, projects and tasks cost, and the margin of a project.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_BILLING_HOURS_EDIT,
		'Edit billing hours',
		'Bill other hours for a time log than were worked, with a reason.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_TIMESHEETS_REOPEN,
		'Reopen approved timesheets',
		'Unlock an approved timesheet so that its time can be corrected.'
	),
	forManagers(
		ProjectCostingPermissions.PROJECT_BUDGETS_VIEW,
		'View project budgets',
		'See the budget of a project, its versions and what is left of it.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_BUDGETS_EDIT,
		'Edit project budgets',
		'Draft, revise and submit the budget of a project.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_BUDGETS_APPROVE,
		'Approve project budgets',
		'Approve or reject a submitted project budget.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_BILLING_PLAN_EDIT,
		'Edit billing plans',
		'Plan what a project bills and when, and set up its retainer.'
	),
	forManagers(
		ProjectCostingPermissions.PROJECT_ALLOCATIONS_VIEW,
		'View allocations',
		'See who is allocated to which project, and the capacity of each person.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_ALLOCATIONS_EDIT,
		'Edit allocations',
		'Allocate people and open roles to projects by week, and set capacity targets.'
	),
	forAdministrators(
		ProjectCostingPermissions.PROJECT_UPDATES_MANAGE,
		'Manage project updates',
		'Collect answers from the team, and publish updates of a project to its members and stakeholders.'
	),
	forManagers(
		ProjectCostingPermissions.PROJECT_COSTING_REPORTS_VIEW,
		'View project costing reports',
		'Read the reports on project budgets, progress and utilization. Costs and margins need their own permission.'
	)
];
