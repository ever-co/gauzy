import {
	BaseEntityEnum,
	IRecordType,
	PermissionsEnum,
	RecordTypeOriginEnum,
	RecordTypeScopeEnum
} from '@gauzy/contracts';
import { ORGANIZATION_CONTACT_COMMENT_PERMISSIONS } from '../organization-contact/organization-contact-comment-access.permissions';
import { TASK_COMMENT_PERMISSIONS } from '../tasks/task-comment-access.permissions';

/** A core record type as written below: keyed by its `BaseEntityEnum` value, of one organization. */
type CoreRecordTypeDeclaration = Omit<IRecordType, 'key' | 'origin' | 'scope'> & { readonly key: BaseEntityEnum };

/** The registry entry of a core record type. */
function coreRecordType(declaration: CoreRecordTypeDeclaration): IRecordType {
	return {
		...declaration,
		origin: RecordTypeOriginEnum.CORE,
		scope: RecordTypeScopeEnum.ORGANIZATION
	};
}

/**
 * The record types the platform core declares.
 *
 * Permissions come from the type's comment access policy when it has one, and otherwise are those its list (view) and
 * update (edit) routes ask for. Title and search fields come from the search index the entry names; `titleField` is
 * set only for a type that has none. Types owned by a plugin (documents, chat messages, orders) are registered by
 * that plugin.
 */
export const CORE_RECORD_TYPES: readonly IRecordType[] = [
	coreRecordType({
		key: BaseEntityEnum.Employee,
		entity: 'Employee',
		labels: { singular: 'Employee', plural: 'Employees' },
		permissions: { view: [PermissionsEnum.ORG_EMPLOYEES_VIEW], edit: [PermissionsEnum.ORG_EMPLOYEES_EDIT] },
		apiPath: '/employee',
		link: '/pages/employees/view/:id',
		searchIndex: 'employee'
	}),
	coreRecordType({
		key: BaseEntityEnum.Candidate,
		entity: 'Candidate',
		labels: { singular: 'Candidate', plural: 'Candidates' },
		permissions: { view: [PermissionsEnum.ORG_CANDIDATES_VIEW], edit: [PermissionsEnum.ORG_CANDIDATES_EDIT] },
		apiPath: '/candidate',
		link: '/pages/employees/candidates/edit/:id'
	}),
	coreRecordType({
		key: BaseEntityEnum.OrganizationContact,
		entity: 'OrganizationContact',
		labels: { singular: 'Contact', plural: 'Contacts' },
		permissions: {
			view: ORGANIZATION_CONTACT_COMMENT_PERMISSIONS.readPermissions,
			edit: ORGANIZATION_CONTACT_COMMENT_PERMISSIONS.writePermissions
		},
		apiPath: '/organization-contact',
		link: '/pages/contacts/view/:id',
		searchIndex: 'organization_contact',
		querySchema: 'organizationContact'
	}),
	coreRecordType({
		key: BaseEntityEnum.OrganizationProject,
		entity: 'OrganizationProject',
		labels: { singular: 'Project', plural: 'Projects' },
		permissions: {
			view: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_PROJECT_VIEW],
			edit: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_PROJECT_EDIT]
		},
		apiPath: '/organization-projects',
		link: '/pages/organization/projects/view/:id',
		searchIndex: 'project'
	}),
	coreRecordType({
		key: BaseEntityEnum.Task,
		entity: 'Task',
		labels: { singular: 'Task', plural: 'Tasks' },
		// The task's comment rule opens reads only, so editing is what the task update route asks for.
		permissions: {
			view: TASK_COMMENT_PERMISSIONS.readPermissions,
			edit: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TASK_EDIT]
		},
		apiPath: '/tasks',
		link: '/pages/tasks/view/:id',
		searchIndex: 'task',
		querySchema: 'task'
	}),
	coreRecordType({
		key: BaseEntityEnum.OrganizationTeam,
		entity: 'OrganizationTeam',
		labels: { singular: 'Team', plural: 'Teams' },
		permissions: {
			view: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TEAM_VIEW],
			edit: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ORG_TEAM_EDIT]
		},
		apiPath: '/organization-team',
		link: '/pages/organization/teams/view/:id',
		titleField: 'name'
	}),
	coreRecordType({
		// Estimates are invoices too: the same rows, told apart by `isEstimate`.
		key: BaseEntityEnum.Invoice,
		entity: 'Invoice',
		labels: { singular: 'Invoice', plural: 'Invoices' },
		permissions: { view: [PermissionsEnum.INVOICES_VIEW], edit: [PermissionsEnum.INVOICES_EDIT] },
		apiPath: '/invoices',
		link: '/pages/accounting/invoices/view/:id',
		searchIndex: 'invoice'
	}),
	coreRecordType({
		key: BaseEntityEnum.Payment,
		entity: 'Payment',
		labels: { singular: 'Payment', plural: 'Payments' },
		permissions: { view: [PermissionsEnum.ORG_PAYMENT_VIEW], edit: [PermissionsEnum.ORG_PAYMENT_ADD_EDIT] },
		apiPath: '/payments',
		link: '/pages/accounting/payments/view/:id'
	}),
	coreRecordType({
		key: BaseEntityEnum.Expense,
		entity: 'Expense',
		labels: { singular: 'Expense', plural: 'Expenses' },
		permissions: { view: [PermissionsEnum.ORG_EXPENSES_VIEW], edit: [PermissionsEnum.ORG_EXPENSES_EDIT] },
		apiPath: '/expense',
		link: '/pages/accounting/expenses/view/:id',
		searchIndex: 'expense'
	}),
	coreRecordType({
		key: BaseEntityEnum.Income,
		entity: 'Income',
		labels: { singular: 'Income', plural: 'Incomes' },
		permissions: { view: [PermissionsEnum.ORG_INCOMES_VIEW], edit: [PermissionsEnum.ORG_INCOMES_EDIT] },
		apiPath: '/income',
		link: '/pages/accounting/income/view/:id',
		searchIndex: 'income'
	}),
	coreRecordType({
		key: BaseEntityEnum.OrganizationVendor,
		entity: 'OrganizationVendor',
		labels: { singular: 'Vendor', plural: 'Vendors' },
		permissions: { view: [], edit: [PermissionsEnum.ALL_ORG_EDIT] },
		apiPath: '/organization-vendors',
		link: '/pages/organization/vendors/view/:id',
		titleField: 'name'
	}),
	coreRecordType({
		key: BaseEntityEnum.Product,
		entity: 'Product',
		labels: { singular: 'Product', plural: 'Products' },
		permissions: { view: [PermissionsEnum.ORG_INVENTORY_VIEW], edit: [PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT] },
		apiPath: '/products',
		link: '/pages/organization/inventory/view/:id',
		searchIndex: 'product'
	}),
	coreRecordType({
		key: BaseEntityEnum.Equipment,
		entity: 'Equipment',
		labels: { singular: 'Equipment', plural: 'Equipment' },
		permissions: { view: [], edit: [PermissionsEnum.ORG_EQUIPMENT_EDIT] },
		apiPath: '/equipment',
		link: '/pages/organization/equipment/view/:id',
		titleField: 'name'
	}),
	coreRecordType({
		key: BaseEntityEnum.Goal,
		entity: 'Goal',
		labels: { singular: 'Goal', plural: 'Goals' },
		permissions: { view: [], edit: [PermissionsEnum.GOALS_EDIT] },
		apiPath: '/goals',
		titleField: 'name'
	})
];
