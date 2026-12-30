import { PermissionGroups, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { DEFAULT_ROLE_PERMISSIONS } from './default-role-permissions';

/**
 * What a new tenant's roles hold. `role_permission` rows are written from `DEFAULT_ROLE_PERMISSIONS` when a tenant
 * is created, so a gap here is a gap in every tenant created after it, and the role editor cannot close all of
 * them: a super admin may not edit the SUPER_ADMIN role's own permissions.
 */
const defaultsOf = (role: RolesEnum): Set<PermissionsEnum> =>
	new Set(DEFAULT_ROLE_PERMISSIONS.find((entry) => entry.role === role)?.defaultEnabledPermissions ?? []);

const ALL = Object.values(PermissionsEnum);

/** Granted by an administrator or a feature, never by default (see `OfflineSyncController`). */
const GRANTED_ONLY_ON_PURPOSE = [
	PermissionsEnum.OFFLINE_OPERATIONS_SYNC,
	PermissionsEnum.OFFLINE_EXCEPTIONS_VIEW,
	PermissionsEnum.OFFLINE_EXCEPTIONS_RESOLVE
];

/** The two permissions above an organization's administrator: editing super admins and the global settings. */
const SUPER_ADMIN_ONLY = [PermissionsEnum.SUPER_ADMIN_EDIT, PermissionsEnum.GLOBAL_SETTING];

/** Company money, pay, every email the platform sent (password resets included), credentials and the role editor. */
const NOT_FOR_EMPLOYEES_OR_MANAGERS = [
	PermissionsEnum.ORG_PAYROLL_VIEW,
	PermissionsEnum.ORG_PAYROLL_EDIT,
	PermissionsEnum.ORG_PAYROLL_APPROVE,
	PermissionsEnum.ORG_PAYMENT_VIEW,
	PermissionsEnum.ORG_PAYMENT_ADD_EDIT,
	PermissionsEnum.ORG_INCOMES_VIEW,
	PermissionsEnum.ORG_INCOMES_EDIT,
	PermissionsEnum.ORG_EXPENSES_VIEW,
	PermissionsEnum.ORG_EXPENSES_EDIT,
	PermissionsEnum.ACCOUNTING_DASHBOARD,
	PermissionsEnum.VIEW_ALL_EMAILS,
	PermissionsEnum.INTEGRATION_VIEW,
	PermissionsEnum.INTEGRATION_EDIT,
	PermissionsEnum.WEBHOOKS_VIEW,
	PermissionsEnum.WEBHOOKS_CREATE,
	PermissionsEnum.AI_CHAT_SETTINGS,
	PermissionsEnum.CHANGE_ROLES_PERMISSIONS,
	PermissionsEnum.ORG_USERS_EDIT,
	PermissionsEnum.ORG_EMPLOYEES_ADD,
	PermissionsEnum.ORG_EMPLOYEES_DELETE,
	PermissionsEnum.TENANT_SETTING,
	PermissionsEnum.TENANT_API_KEY_CREATE,
	PermissionsEnum.ACCESS_DELETE_ALL_DATA
];

describe('DEFAULT_ROLE_PERMISSIONS', () => {
	it('gives SUPER_ADMIN every permission except the ones only granted on purpose', () => {
		const held = defaultsOf(RolesEnum.SUPER_ADMIN);

		expect(ALL.filter((permission) => !held.has(permission))).toEqual(GRANTED_ONLY_ON_PURPOSE);
	});

	it('gives ADMIN everything SUPER_ADMIN holds except editing super admins and the global settings', () => {
		const held = defaultsOf(RolesEnum.ADMIN);

		expect(ALL.filter((permission) => !held.has(permission))).toEqual(
			ALL.filter(
				(permission) => SUPER_ADMIN_ONLY.includes(permission) || GRANTED_ONLY_ON_PURPOSE.includes(permission)
			)
		);
	});

	it('gives ADMIN the whole Administration group, which the role editor shows only for that role', () => {
		const held = defaultsOf(RolesEnum.ADMIN);

		expect(PermissionGroups.ADMINISTRATION.filter((permission) => !held.has(permission))).toEqual([]);
	});

	it('gives MANAGER everything EMPLOYEE holds', () => {
		const manager = defaultsOf(RolesEnum.MANAGER);

		expect([...defaultsOf(RolesEnum.EMPLOYEE)].filter((permission) => !manager.has(permission))).toEqual([]);
	});

	it('lets an employee request time off, but not decide on it or change the policies', () => {
		const employee = defaultsOf(RolesEnum.EMPLOYEE);

		expect(employee.has(PermissionsEnum.TIME_OFF_ADD)).toBe(true);
		expect(employee.has(PermissionsEnum.TIME_OFF_POLICY_VIEW)).toBe(true);
		for (const permission of [
			PermissionsEnum.TIME_OFF_EDIT,
			PermissionsEnum.TIME_OFF_DELETE,
			PermissionsEnum.TIME_OFF_POLICY_ADD,
			PermissionsEnum.TIME_OFF_POLICY_EDIT,
			PermissionsEnum.TIME_OFF_POLICY_DELETE
		]) {
			expect(employee.has(permission)).toBe(false);
		}
	});

	it('lets only a role that holds the company money act for every employee', () => {
		// CHANGE_SELECTED_EMPLOYEE turns every grant that reads one's own figures into a read of everyone's: the
		// dashboard grants answer every employee's income, expenses, bonus and profit (`/employee-statistics`), and
		// EMPLOYEE_EXPENSES_VIEW every employee's recurring expenses. MANAGER holds those grants as an employee does.
		const companyMoney = [
			PermissionsEnum.ORG_INCOMES_VIEW,
			PermissionsEnum.ORG_EXPENSES_VIEW,
			PermissionsEnum.ACCOUNTING_DASHBOARD
		];
		const actingForEveryone = DEFAULT_ROLE_PERMISSIONS.filter(({ defaultEnabledPermissions }) =>
			defaultEnabledPermissions.includes(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)
		);

		expect(actingForEveryone.map(({ role }) => role)).toEqual([RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN]);
		for (const { defaultEnabledPermissions } of actingForEveryone) {
			expect(companyMoney.filter((permission) => !defaultEnabledPermissions.includes(permission))).toEqual([]);
		}
	});

	it.each([RolesEnum.EMPLOYEE, RolesEnum.MANAGER])(
		'keeps company money, pay, sent emails, credentials and administration away from %s',
		(role) => {
			const held = defaultsOf(role);

			expect(NOT_FOR_EMPLOYEES_OR_MANAGERS.filter((permission) => held.has(permission))).toEqual([]);
		}
	);
});
