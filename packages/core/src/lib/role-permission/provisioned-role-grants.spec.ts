/**
 * 🛑 This import must stay FIRST, before any import that pulls a core entity — the entity graph has
 * to finish initializing before the entities are evaluated.
 */
import '../core/entities/internal';
import { DataSource } from 'typeorm';
import { defineConfig, environment, resetConfig } from '@gauzy/config';
import { IRole, IRolePermission, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { GauzyCorePlugin } from '@gauzy/plugin';
import { DEFAULT_ROLE_PERMISSIONS } from './default-role-permissions';
import { createRolePermissions } from './role-permission.seed';
import { getProvisionedGrants } from './provisioned-role-grants';

/**
 * What a role of a tenant provisioned from scratch is granted, and that the seed writes exactly those grants.
 */

@GauzyCorePlugin({
	permissions: [
		{ value: 'ACME_SHIPMENTS_VIEW', label: 'View shipments', defaultFor: [RolesEnum.ADMIN, RolesEnum.EMPLOYEE] },
		{ value: 'ACME_SHIPMENTS_EDIT', label: 'Edit shipments', defaultFor: [RolesEnum.ADMIN] },
		{ value: 'ACME_SHIPMENTS_AUDIT', label: 'Audit shipments' }
	]
})
class AcmeShipmentsPlugin {}

function platformDefaultsOf(roleName: RolesEnum): string[] {
	return DEFAULT_ROLE_PERMISSIONS.find(({ role }) => role === roleName).defaultEnabledPermissions;
}

/**
 * `environment.demo` is read from `process.env.DEMO` once, when `@gauzy/config` loads, and Nx loads the committed
 * `.env.local` (DEMO=true) into a local test run: without pinning it, the seeded row counts depend on that file.
 * Assigned directly rather than with `jest.replaceProperty`, which `jest.restoreAllMocks()` would undo.
 */
let savedEnvironmentDemo: boolean;

beforeAll(() => {
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
	savedEnvironmentDemo = environment.demo;
	environment.demo = false;
});

afterEach(() => resetConfig());

afterAll(() => {
	jest.restoreAllMocks();
	environment.demo = savedEnvironmentDemo;
});

describe('getProvisionedGrants', () => {
	it('grants exactly the platform defaults of each role when no plugin declares a permission', () => {
		for (const { role } of DEFAULT_ROLE_PERMISSIONS) {
			expect(getProvisionedGrants(role)).toEqual(new Set(platformDefaultsOf(role)));
		}
	});

	it('adds a loaded plugin permission to the roles its defaultFor names and to no other role', async () => {
		await defineConfig({ plugins: [AcmeShipmentsPlugin] });

		const adminGrants = [...platformDefaultsOf(RolesEnum.ADMIN), 'ACME_SHIPMENTS_VIEW', 'ACME_SHIPMENTS_EDIT'];
		const employeeGrants = [...platformDefaultsOf(RolesEnum.EMPLOYEE), 'ACME_SHIPMENTS_VIEW'];
		expect(getProvisionedGrants(RolesEnum.ADMIN)).toEqual(new Set(adminGrants));
		expect(getProvisionedGrants(RolesEnum.EMPLOYEE)).toEqual(new Set(employeeGrants));
		expect(getProvisionedGrants(RolesEnum.MANAGER)).toEqual(new Set(platformDefaultsOf(RolesEnum.MANAGER)));
	});

	it('grants nothing a plugin the installation does not load declares', () => {
		expect(getProvisionedGrants(RolesEnum.ADMIN).has('ACME_SHIPMENTS_VIEW')).toBe(false);
	});

	it('grants a platform permission to a role a plugin declaring it names', async () => {
		expect(platformDefaultsOf(RolesEnum.VIEWER)).not.toContain(PermissionsEnum.ORG_EXPENSES_VIEW);
		@GauzyCorePlugin({
			permissions: [
				{ value: PermissionsEnum.ORG_EXPENSES_VIEW, label: 'View expenses', defaultFor: [RolesEnum.VIEWER] }
			]
		})
		class AcmeExpensesPlugin {}
		await defineConfig({ plugins: [AcmeExpensesPlugin] });

		expect(getProvisionedGrants(RolesEnum.VIEWER).has(PermissionsEnum.ORG_EXPENSES_VIEW)).toBe(true);
	});

	it('grants nothing to a role the platform has no defaults for unless a declaration names it', () => {
		expect(getProvisionedGrants('ACME_AUDITOR').size).toBe(0);
	});
});

describe('createRolePermissions (seed)', () => {
	const tenant = { id: 'tenant-acme', name: 'Acme' } as ITenant;
	const roles = DEFAULT_ROLE_PERMISSIONS.map(({ role }) => ({ id: `role-${role}`, name: role, tenant }) as IRole);

	async function seededRows(): Promise<IRolePermission[]> {
		const save = jest.fn(async (rows: IRolePermission[]) => rows);
		const dataSource = { manager: { save } } as unknown as DataSource;
		await createRolePermissions(dataSource, roles, [tenant]);
		return save.mock.calls.flatMap(([rows]) => rows);
	}

	it('switches on exactly the provisioned grants of each role, plugin ones included', async () => {
		await defineConfig({ plugins: [AcmeShipmentsPlugin] });

		const rows = await seededRows();

		for (const role of roles) {
			const enabled = rows
				.filter((row) => row.role.name === role.name && row.enabled)
				.map((row) => row.permission);
			expect(new Set(enabled)).toEqual(getProvisionedGrants(role.name));
		}
	});

	it('writes one row of every platform and declared permission for each role', async () => {
		await defineConfig({ plugins: [AcmeShipmentsPlugin] });

		const rows = await seededRows();

		const catalogueSize = Object.values(PermissionsEnum).length + 3;
		expect(rows).toHaveLength(roles.length * catalogueSize);
	});
});
