import { gauzyToggleFeatures } from '@gauzy/config';
import { FeatureEnum, IFeatureCreateInput } from '@gauzy/contracts';
import { COMMERCE_CATALOGUE } from './commerce-feature-catalogue';

const features = gauzyToggleFeatures;

/**
 * The commerce catalogue, in the shape the fresh-install seed reads.
 *
 * Derived from the one definition in `commerce-feature-catalogue.ts` rather than restated here, so
 * this list and the `feature` rows written by `1791000000510-SeedCoreFeatures` cannot drift: the
 * seed path that runs on a database with no users *deletes* every `feature` and `feature_organization`
 * row and recreates only what this array holds, so a code stated twice is a code that can be dropped
 * by one path and kept by the other.
 *
 * `isEnabled` is the catalogue's `defaultEnabled`, which is the appendix B §4 default: `true` for a
 * code marked *on* (enabled toggle row), `false` for a code marked *off* (the seed writes the toggle
 * row disabled, and the guard resolves it exactly as it resolves the migration's absent row).
 *
 * `code` is asserted to `FeatureEnum` because the compiled enum is the platform's own list of codes
 * and these codes are registered by the catalogue, not by an edit to the enum — the same reason the
 * migration writes them as text, which is what the `varchar` column holds and what the guard compares.
 */
const commerceFeatures: IFeatureCreateInput[] = COMMERCE_CATALOGUE.map((feature) => ({
	name: feature.name,
	code: feature.code as FeatureEnum,
	description: feature.description,
	image: feature.image as string,
	link: feature.link,
	status: feature.status,
	icon: feature.icon,
	isEnabled: feature.defaultEnabled
}));

export const DEFAULT_FEATURES: IFeatureCreateInput[] = [
	{
		name: 'Dashboard',
		code: FeatureEnum.FEATURE_DASHBOARD,
		description:
			'Go to dashboard, Manage Employee Statistics, Time Tracking Dashboard',
		image: 'dashboard.png',
		link: 'dashboard/accounting',
		isEnabled: features.FEATURE_DASHBOARD,
		icon: 'home-outline',
		status: 'info'
	},
	{
		name: 'Time Tracking',
		code: FeatureEnum.FEATURE_TIME_TRACKING,
		description: 'Download Desktop App, Create First Timesheet',
		image: 'time-tracking-timesheet.png',
		link: 'employees/timesheets',
		isEnabled: features.FEATURE_TIME_TRACKING,
		icon: 'file-text-outline',
		status: 'primary'
	},
	{
		name: 'Estimate',
		code: FeatureEnum.FEATURE_ESTIMATE,
		description: 'Manage Estimate, Create First Estimate',
		image: 'estimate.png',
		link: 'accounting/invoices/estimates',
		isEnabled: features.FEATURE_ESTIMATE,
		icon: 'file-text-outline',
		status: 'success',
		children: [
			{
				name: 'Estimate Received',
				code: FeatureEnum.FEATURE_ESTIMATE_RECEIVED,
				description:
					'Manage Received Estimate, Accept and Reject Estimate',
				image: 'estimate-received.png',
				link: 'accounting/invoices/estimates',
				isEnabled: features.FEATURE_ESTIMATE_RECEIVED,
				icon: 'file-text-outline',
				status: 'warning'
			}
		]
	},
	{
		name: 'Invoice',
		code: FeatureEnum.FEATURE_INVOICE,
		description: 'Manage Invoice, Create First Invoice',
		image: 'invoice.png',
		link: 'accounting/invoices',
		isEnabled: features.FEATURE_INVOICE,
		icon: 'file-text-outline',
		status: 'warning',
		children: [
			{
				name: 'Invoice Received',
				code: FeatureEnum.FEATURE_INVOICE_RECEIVED,
				description: 'View Received Invoice',
				image: 'invoice-received.png',
				link: 'accounting/invoices/received-invoices',
				isEnabled: features.FEATURE_INVOICE_RECEIVED,
				icon: 'file-text-outline',
				status: 'info'
			}
		]
	},
	{
		name: 'Income',
		code: FeatureEnum.FEATURE_INCOME,
		description: 'Create First Income',
		image: 'income.png',
		link: 'accounting/income',
		isEnabled: features.FEATURE_INCOME,
		icon: 'file-text-outline',
		status: 'primary'
	},
	{
		name: 'Expense',
		code: FeatureEnum.FEATURE_EXPENSE,
		description: 'Create First Expense',
		image: 'expense.png',
		link: 'accounting/expenses',
		isEnabled: features.FEATURE_EXPENSE,
		icon: 'file-text-outline',
		status: 'info',
		children: [
			{
				name: 'Employee Recurring Expense',
				code: FeatureEnum.FEATURE_EMPLOYEE_RECURRING_EXPENSE,
				description: 'Manage Employee Recurring Expense',
				image: 'recurring-expense.png',
				link: 'employees/recurring-expenses',
				isEnabled: features.FEATURE_EMPLOYEE_RECURRING_EXPENSE,
				icon: 'file-text-outline',
				status: 'primary'
			},
			{
				name: 'Organization Recurring Expenses',
				code: FeatureEnum.FEATURE_ORGANIZATION_RECURRING_EXPENSE,
				description:
					'Manage Organization Recurring Expenses, Create First Recurring Expenses',
				image: 'organization-recurring-expense.png',
				link: 'organization/expense-recurring',
				isEnabled: features.FEATURE_ORGANIZATION_RECURRING_EXPENSE,
				icon: 'file-text-outline',
				status: 'warning'
			}
		]
	},
	{
		name: 'Payment',
		code: FeatureEnum.FEATURE_PAYMENT,
		description: 'Manage Payment, Create First Payment',
		image: 'payment.png',
		link: 'accounting/payments',
		isEnabled: features.FEATURE_PAYMENT,
		icon: 'file-text-outline',
		status: 'success'
	},
	{
		name: 'Proposal',
		code: FeatureEnum.FEATURE_PROPOSAL,
		description: 'Manage Proposal, Register First Proposal',
		image: 'proposal.png',
		link: 'sales/proposals',
		isEnabled: features.FEATURE_PROPOSAL,
		icon: 'file-text-outline',
		status: 'warning',
		children: [
			{
				name: 'Proposal Template',
				code: FeatureEnum.FEATURE_PROPOSAL_TEMPLATE,
				description: 'Create First Proposal Template',
				image: 'proposal-template.png',
				link: 'jobs/proposal-template',
				isEnabled: features.FEATURE_PROPOSAL_TEMPLATE,
				icon: 'file-text-outline',
				status: 'primary'
			}
		]
	},
	{
		name: 'Sales Pipeline',
		code: FeatureEnum.FEATURE_PIPELINE,
		description: 'Create Sales Pipeline',
		image: 'pipeline.png',
		link: 'sales/pipelines',
		isEnabled: features.FEATURE_PIPELINE,
		icon: 'file-text-outline',
		status: 'info',
		children: [
			{
				name: 'Sales Pipeline Deal',
				code: FeatureEnum.FEATURE_PIPELINE_DEAL,
				description: 'Create Sales Pipeline Deal',
				image: 'pipeline-deal.png',
				link: 'sales/pipelines',
				isEnabled: features.FEATURE_PIPELINE_DEAL,
				icon: 'file-text-outline',
				status: 'success'
			}
		]
	},
	{
		name: 'Task Dashboard',
		code: FeatureEnum.FEATURE_DASHBOARD_TASK,
		description: 'Task Dashboard',
		image: 'task-dashboard.png',
		link: 'tasks/dashboard',
		isEnabled: features.FEATURE_DASHBOARD_TASK,
		icon: 'file-text-outline',
		status: 'primary',
		children: [
			{
				name: 'Team Task Dashboard',
				code: FeatureEnum.FEATURE_TEAM_TASK,
				description: 'Team Task Dashboard',
				image: 'team-task.png',
				link: 'tasks/team',
				isEnabled: features.FEATURE_TEAM_TASK,
				icon: 'file-text-outline',
				status: 'info'
			},
			{
				name: 'My Task Dashboard',
				code: FeatureEnum.FEATURE_MY_TASK,
				description: 'My Task Dashboard',
				image: 'team-task.png',
				link: 'tasks/me',
				isEnabled: features.FEATURE_MY_TASK,
				icon: 'file-text-outline',
				status: 'success'
			}
		]
	},
	{
		name: 'Jobs',
		code: FeatureEnum.FEATURE_JOB,
		description: 'Job Search & Jobs Matching',
		image: 'job.png',
		link: 'jobs/search',
		isEnabled: features.FEATURE_JOB,
		icon: 'file-text-outline',
		status: 'warning'
	},
	{
		name: 'Employees',
		code: FeatureEnum.FEATURE_EMPLOYEES,
		description: 'Manage Employees, Add or Invite Employees',
		image: 'employee.png',
		link: 'employees',
		isEnabled: features.FEATURE_EMPLOYEES,
		icon: 'file-text-outline',
		status: 'success',
		children: [
			{
				name: 'Employee Level',
				code: FeatureEnum.FEATURE_EMPLOYEE_LEVEL,
				description: 'Manage Employee Level',
				image: 'employee-level.png',
				link: 'employees/employee-level',
				isEnabled: features.FEATURE_EMPLOYEE_LEVEL,
				icon: 'file-text-outline',
				status: 'warning'
			},
			{
				name: 'Employee Position',
				code: FeatureEnum.FEATURE_EMPLOYEE_POSITION,
				description: 'Manage Employee Position',
				image: 'position.png',
				link: 'employees/positions',
				isEnabled: features.FEATURE_EMPLOYEE_POSITION,
				icon: 'file-text-outline',
				status: 'success'
			},
			{
				name: 'Employee Time Off',
				code: FeatureEnum.FEATURE_EMPLOYEE_TIMEOFF,
				description: 'Manage Employee Time Off',
				image: 'timeoff.png',
				link: 'employees/time-off',
				isEnabled: features.FEATURE_EMPLOYEE_TIMEOFF,
				icon: 'file-text-outline',
				status: 'info'
			},
			{
				name: 'Employee Approval',
				code: FeatureEnum.FEATURE_EMPLOYEE_APPROVAL,
				description: 'Employee Approval Request',
				image: 'approval.png',
				link: 'employees/approvals',
				isEnabled: features.FEATURE_EMPLOYEE_APPROVAL,
				icon: 'file-text-outline',
				status: 'success'
			},
			{
				name: 'Employee Approval Policy',
				code: FeatureEnum.FEATURE_EMPLOYEE_APPROVAL_POLICY,
				description: 'Manage Employee Approval Request Policy',
				image: 'approval-policy.png',
				link: 'organization/approval-policy',
				isEnabled: features.FEATURE_EMPLOYEE_APPROVAL_POLICY,
				icon: 'file-text-outline',
				status: 'info'
			}
		]
	},
	{
		name: 'Time Activity',
		code: FeatureEnum.FEATURE_EMPLOYEE_TIME_ACTIVITY,
		description:
			'Manage Time Activity, Screenshots, App, Visited Sites, Activities',
		image: 'screenshot.png',
		link: 'employees/activity',
		isEnabled: features.FEATURE_EMPLOYEE_TIME_ACTIVITY,
		icon: 'file-text-outline',
		status: 'primary'
	},
	{
		name: 'Timesheet',
		code: FeatureEnum.FEATURE_EMPLOYEE_TIMESHEETS,
		description:
			'Manage Employee Timesheet Daily, Weekly, Calendar, Create First Timesheet',
		image: 'timesheet.png',
		link: 'employees/timesheets/daily',
		isEnabled: features.FEATURE_EMPLOYEE_TIMESHEETS,
		icon: 'file-text-outline',
		status: 'info'
	},
	{
		name: 'Appointment & Schedule',
		code: FeatureEnum.FEATURE_EMPLOYEE_APPOINTMENT,
		description:
			'Employee Appointment, Schedules & Book Public Appointment',
		image: 'appointment.png',
		link: 'employees/appointments',
		isEnabled: features.FEATURE_EMPLOYEE_APPOINTMENT,
		icon: 'file-text-outline',
		status: 'warning'
	},
	{
		name: 'Candidate',
		code: FeatureEnum.FEATURE_EMPLOYEE_CANDIDATE,
		description: 'Manage Candidates, Interviews & Invites',
		image: 'candidate.png',
		link: 'employees/candidates',
		isEnabled: features.FEATURE_EMPLOYEE_CANDIDATE,
		icon: 'file-text-outline',
		status: 'success',
		children: [
			{
				name: 'Manage Interview',
				code: FeatureEnum.FEATURE_MANAGE_INTERVIEW,
				description: 'Manage Candidate Interviews',
				image: 'interview.png',
				link: 'employees/candidates/interviews/calendar',
				isEnabled: features.FEATURE_MANAGE_INTERVIEW,
				icon: 'file-text-outline',
				status: 'warning'
			},
			{
				name: 'Manage Invite',
				code: FeatureEnum.FEATURE_MANAGE_INVITE,
				description: 'Manage Invites, Create First Candidate Invites',
				image: 'invite.png',
				link: 'employees/candidates/invites',
				isEnabled: features.FEATURE_MANAGE_INVITE,
				icon: 'file-text-outline',
				status: 'primary'
			}
		]
	},
	{
		name: 'Manage Organization',
		code: FeatureEnum.FEATURE_ORGANIZATION,
		description: 'Manage Organization Details, Location and Settings',
		image: 'organization-detail.png',
		link: 'organizations',
		isEnabled: features.FEATURE_ORGANIZATION,
		icon: 'file-text-outline',
		status: 'info',
		children: [
			{
				name: 'Help Center',
				code: FeatureEnum.FEATURE_ORGANIZATION_HELP_CENTER,
				description: 'Find out more about how to use Gauzy',
				image: 'help.png',
				link: 'help',
				isEnabled: features.FEATURE_ORGANIZATION_HELP_CENTER,
				icon: 'file-text-outline',
				status: 'primary'
			},
			{
				name: 'Organization Tag',
				code: FeatureEnum.FEATURE_ORGANIZATION_TAG,
				description: 'Manage Organization Tag, Create First Tag',
				image: 'tag.png',
				link: 'organization/tags',
				isEnabled: features.FEATURE_ORGANIZATION_TAG,
				icon: 'file-text-outline',
				status: 'primary'
			},
			{
				name: 'Organization Equipment',
				code: FeatureEnum.FEATURE_ORGANIZATION_EQUIPMENT,
				description:
					'Manage Organization Equipment, Create First Equipment',
				image: 'equipment.png',
				link: 'organization/equipment',
				isEnabled: features.FEATURE_ORGANIZATION_EQUIPMENT,
				icon: 'file-text-outline',
				status: 'warning'
			},
			{
				name: 'Organization Vendor',
				code: FeatureEnum.FEATURE_ORGANIZATION_VENDOR,
				description: 'Manage Organization Vendor, Create First Vendor',
				image: 'vendor.png',
				link: 'organization/vendors',
				isEnabled: features.FEATURE_ORGANIZATION_VENDOR,
				icon: 'file-text-outline',
				status: 'primary'
			},
			{
				name: 'Organization Department',
				code: FeatureEnum.FEATURE_ORGANIZATION_DEPARTMENT,
				description:
					'Manage Organization Department, Create First Department',
				image: 'department.png',
				link: 'organization/departments',
				isEnabled: features.FEATURE_ORGANIZATION_DEPARTMENT,
				icon: 'file-text-outline',
				status: 'success'
			},
			{
				name: 'Organization Employment Type',
				code: FeatureEnum.FEATURE_ORGANIZATION_EMPLOYMENT_TYPE,
				description: 'Manage Organization Employment Type',
				image: 'employment-type.png',
				link: 'organization/employment-types',
				isEnabled: features.FEATURE_ORGANIZATION_EMPLOYMENT_TYPE,
				icon: 'file-text-outline',
				status: 'success'
			}
		]
	},
	{
		name: 'Product Inventory',
		code: FeatureEnum.FEATURE_ORGANIZATION_INVENTORY,
		description: 'Manage Product Inventory, Create First Product',
		image: 'inventory.png',
		link: 'organization/inventory/all',
		isEnabled: features.FEATURE_ORGANIZATION_INVENTORY,
		icon: 'file-text-outline',
		status: 'primary'
	},
	{
		name: 'Project',
		code: FeatureEnum.FEATURE_ORGANIZATION_PROJECT,
		description: 'Manage Project, Create First Project',
		image: 'project.png',
		link: 'organization/projects',
		isEnabled: features.FEATURE_ORGANIZATION_PROJECT,
		icon: 'file-text-outline',
		status: 'success'
	},
	{
		name: 'Organization Team',
		code: FeatureEnum.FEATURE_ORGANIZATION_TEAM,
		description: 'Manage Organization Team, Create First Team',
		image: 'team.png',
		link: 'organization/teams',
		isEnabled: features.FEATURE_ORGANIZATION_TEAM,
		icon: 'file-text-outline',
		status: 'warning'
	},
	{
		name: 'Organization Document',
		code: FeatureEnum.FEATURE_ORGANIZATION_DOCUMENT,
		description: 'Manage Organization Document, Create First Document',
		image: 'document.png',
		link: 'organization/documents',
		isEnabled: features.FEATURE_ORGANIZATION_DOCUMENT,
		icon: 'file-text-outline',
		status: 'primary'
	},
	{
		name: 'Lead, Customer & Client',
		code: FeatureEnum.FEATURE_CONTACT,
		description:
			'Manage Leads, Customers and Clients, Create First Customer/Clients',
		image: 'contact.png',
		link: 'contacts/customers',
		isEnabled: features.FEATURE_CONTACT,
		icon: 'file-text-outline',
		status: 'info'
	},
	{
		name: 'Goal and Objective',
		code: FeatureEnum.FEATURE_GOAL,
		description: 'Manage Goals and Objectives',
		image: 'goal.png',
		link: 'goals',
		isEnabled: features.FEATURE_GOAL,
		icon: 'file-text-outline',
		status: 'warning',
		children: [
			{
				name: 'Goal Time Frame & KPI',
				code: FeatureEnum.FEATURE_GOAL_SETTING,
				description: 'Manage Goal Time Framework & KPIs',
				image: 'goal-setting.png',
				link: 'goals/settings',
				isEnabled: features.FEATURE_GOAL_SETTING,
				icon: 'file-text-outline',
				status: 'success'
			}
		]
	},
	{
		name: 'All Report',
		code: FeatureEnum.FEATURE_REPORT,
		description: 'Manage Expense, Weekly, Time & Activity and etc reports',
		image: 'all-report.png',
		link: 'reports/all',
		isEnabled: features.FEATURE_REPORT,
		icon: 'file-text-outline',
		status: 'success'
	},
	{
		name: 'Users',
		code: FeatureEnum.FEATURE_USER,
		description: 'Manage Tenant Users',
		image: 'user.png',
		link: 'users',
		isEnabled: features.FEATURE_USER,
		icon: 'file-text-outline',
		status: 'primary'
	},
	{
		name: 'Organizations',
		code: FeatureEnum.FEATURE_ORGANIZATIONS,
		description: 'Manage Tenant Organizations',
		image: 'organization.png',
		link: 'organizations',
		isEnabled: features.FEATURE_ORGANIZATIONS,
		icon: 'file-text-outline',
		status: 'success'
	},
	{
		name: 'Apps & Integrations',
		code: FeatureEnum.FEATURE_APP_INTEGRATION,
		description:
			'Manage Available Apps & Integrations Like Upwork & Hubstaff',
		image: 'app-integration.png',
		link: 'integrations/list',
		isEnabled: features.FEATURE_APP_INTEGRATION,
		icon: 'file-text-outline',
		status: 'warning'
	},
	{
		name: 'Email History',
		code: FeatureEnum.FEATURE_EMAIL_HISTORY,
		description: 'Manage Email History',
		image: 'email-history.png',
		link: 'settings/email-history',
		isEnabled: features.FEATURE_EMAIL_HISTORY,
		icon: 'file-text-outline',
		status: 'info',
		children: [
			{
				name: 'Custom Email Template',
				code: FeatureEnum.FEATURE_EMAIL_TEMPLATE,
				description: 'Customize Email Template',
				image: 'email-template.png',
				link: 'settings/email-templates',
				isEnabled: features.FEATURE_EMAIL_TEMPLATE,
				icon: 'file-text-outline',
				status: 'info'
			}
		]
	},
	{
		name: 'Setting',
		code: FeatureEnum.FEATURE_SETTING,
		description: 'Manage Setting',
		image: 'email-history.png',
		link: 'settings',
		isEnabled: features.FEATURE_SETTING,
		icon: 'file-text-outline',
		status: 'primary',
		children: [
			{
				name: 'File Storage',
				code: FeatureEnum.FEATURE_FILE_STORAGE,
				description: 'Manage File Storage Provider',
				image: 'file-storage.png',
				link: 'settings/file-storage',
				isEnabled: features.FEATURE_FILE_STORAGE,
				icon: 'file-text-outline',
				status: 'info'
			},
			{
				name: 'SMS Gateway',
				code: FeatureEnum.FEATURE_SMS_GATEWAY,
				description: 'Manage SMS Gateway',
				image: 'sms-gateway.png',
				link: 'tasks/me',
				isEnabled: features.FEATURE_SMS_GATEWAY,
				icon: 'file-text-outline',
				status: 'primary'
			}
		]
	},
	{
		name: 'Entity Import & Export',
		code: FeatureEnum.FEATURE_IMPORT_EXPORT,
		description: 'Manage Entity Import and Export',
		image: 'import.png',
		link: 'settings/import-export',
		isEnabled: features.FEATURE_IMPORT_EXPORT,
		icon: 'file-text-outline',
		status: 'warning'
	},
	{
		name: 'Custom SMTP',
		code: FeatureEnum.FEATURE_SMTP,
		description: 'Manage Tenant & Organization Custom SMTP',
		image: 'smtp.png',
		link: 'settings/custom-smtp',
		isEnabled: features.FEATURE_SMTP,
		icon: 'file-text-outline',
		status: 'success'
	},
	{
		name: 'Roles & Permissions',
		code: FeatureEnum.FEATURE_ROLES_PERMISSION,
		description: 'Manage Roles & Permissions',
		image: 'role-permission.png',
		link: 'settings/roles',
		isEnabled: features.FEATURE_ROLES_PERMISSION,
		icon: 'home-outline',
		status: 'primary'
	},
	{
		name: 'Documents',
		code: FeatureEnum.FEATURE_DOCUMENTS,
		description: 'Central hub for company documents: uploads, wiki pages, review, and AI knowledge',
		image: 'documents.png',
		link: 'pages/documents',
		isEnabled: features.FEATURE_DOCUMENTS,
		icon: 'book-open-outline',
		status: 'info'
	},
	{
		name: 'Drive',
		code: FeatureEnum.FEATURE_DRIVE,
		description:
			'Drive for the Documents hub: large uploads, folder sharing, public links, file versions, trash and quotas',
		image: 'documents.png',
		link: 'pages/documents',
		isEnabled: features.FEATURE_DRIVE,
		icon: 'hard-drive-outline',
		status: 'info'
	},
	{
		name: 'Chat',
		code: FeatureEnum.FEATURE_CHAT,
		description: 'Chat between employees: channels, direct and group messages, threads, mentions and task cards',
		image: 'chat.png',
		link: 'pages/chat',
		isEnabled: features.FEATURE_CHAT,
		icon: 'message-circle-outline',
		status: 'info'
	},
	{
		name: 'Time Tracking Controls',
		code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS,
		description: 'Organization settings: time under the task project, the web timer, activity measurement',
		image: 'time-tracking-timesheet.png',
		link: 'organizations',
		isEnabled: features.FEATURE_TIME_TRACKING_CONTROLS,
		icon: 'clock-outline',
		status: 'primary'
	},
	...commerceFeatures
];
