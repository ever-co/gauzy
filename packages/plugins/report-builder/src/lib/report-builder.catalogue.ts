import { REPORT_BUILDER_FEATURE_ROW } from './report-builder.features';

/** A report this plugin files into the core report catalogue. */
export interface IPlatformCatalogueReport {
	/** Fixed, so the seed finds the row it wrote and nothing else. */
	readonly id: string;
	readonly name: string;
	/** The key clients route by; the platform definitions link to the row through it. */
	readonly slug: string;
	readonly description: string;
	readonly iconClass: string;
}

/**
 * The "Platform" category of the core report catalogue. The catalogue is shared by every tenant, so the category
 * carries the report builder's feature code: the core report services list it, and the reports filed under it, only
 * for tenants with the feature on. Its id is fixed, so the seed finds the row it wrote and nothing else.
 */
export const PLATFORM_REPORT_CATEGORY = {
	id: '16f40e41-0a0b-4582-830d-e09f51bf1295',
	name: 'Platform',
	iconClass: 'fa-server',
	featureKey: REPORT_BUILDER_FEATURE_ROW.code
} as const;

/** The reports of the "Platform" category: the platform reports of the report builder, in the order they are listed. */
export const PLATFORM_CATALOGUE_REPORTS: readonly IPlatformCatalogueReport[] = [
	{
		id: '24184c43-c378-45e3-a852-c105efde21ec',
		name: 'Background runs',
		slug: 'background-runs',
		description: 'See background report runs per definition with duration, rows, status and requester',
		iconClass: 'fas fa-tasks'
	},
	{
		id: '7fe4446c-3c40-4570-ba61-6e6aa031264b',
		name: 'Report usage',
		slug: 'report-usage',
		description:
			'See runs, readers, exports and schedules per definition, and the definitions nobody ran in 90 days',
		iconClass: 'fas fa-chart-bar'
	},
	{
		id: '45991522-1bfb-414c-a157-9d30a7f7f678',
		name: 'Schedule deliveries',
		slug: 'schedule-deliveries',
		description: 'See sent, skipped and failed deliveries per schedule and period, with their reasons',
		iconClass: 'far fa-paper-plane'
	},
	{
		id: '2413f277-67c7-40fb-9a42-49a779ab434b',
		name: 'Plugin contributions',
		slug: 'plugin-contributions',
		description: 'See what each loaded plugin registers, and the keys two plugins claim',
		iconClass: 'fas fa-puzzle-piece'
	},
	{
		id: 'c6ec64b8-eecd-49c2-829e-45353736d3bc',
		name: 'Job activity',
		slug: 'job-activity',
		description: 'See background job runs per day by job and outcome, failed jobs and dead letters',
		iconClass: 'fas fa-cogs'
	},
	{
		id: '947e7583-060f-4bc0-b2ac-829715ea4e07',
		name: 'Notifications by kind',
		slug: 'notifications-by-kind',
		description: 'See in-app notifications per kind and period',
		iconClass: 'far fa-bell'
	},
	{
		id: 'ff79b3a2-ca46-4f13-8971-1180c9f9313e',
		name: 'Email activity',
		slug: 'email-activity',
		description: 'See emails sent per day by template and status',
		iconClass: 'far fa-envelope'
	},
	{
		id: '6ef95ee0-4d14-4db6-8b54-4b7eba283415',
		name: 'Sign-in activity',
		slug: 'sign-in-activity',
		description: 'See sessions started per day, and failed sign-ins when the sign-in audit is loaded',
		iconClass: 'fas fa-sign-in-alt'
	},
	{
		id: '632897f3-2744-4758-b515-691ecdd355eb',
		name: 'Users and members',
		slug: 'users-and-members',
		description: 'See users by role and status, and members by kind',
		iconClass: 'fas fa-users'
	},
	{
		id: '4fcf4b1a-c2cf-4c8b-89d4-f76d820fa9c3',
		name: 'Parties, addresses and people',
		slug: 'parties-addresses-and-people',
		description: 'See one row per address of customers, suppliers and employees, with the people under them',
		iconClass: 'far fa-address-book'
	},
	{
		id: 'f3148505-ba9d-4f6a-82e6-0be83a475663',
		name: 'Open work items',
		slug: 'open-work-items',
		description: 'See open tasks and assignments by status, priority, assignee and linked record',
		iconClass: 'fas fa-clipboard-list'
	}
];
