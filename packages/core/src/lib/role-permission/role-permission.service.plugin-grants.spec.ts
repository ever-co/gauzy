/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service — the entity graph has
 * to finish initializing before the services (and the repositories they import) are evaluated.
 */
import '../core/entities/internal';
import { defineConfig, environment, resetConfig } from '@gauzy/config';
import { IRolePermission, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { GauzyCorePlugin } from '@gauzy/plugin';
import { MultiORMEnum } from '../core/utils';
import { CrudService } from '../core/crud/crud.service';
import { DEFAULT_ROLE_PERMISSIONS } from './default-role-permissions';
import { RolePermissionService } from './role-permission.service';

/**
 * The permissions a loaded plugin declares with `defaultFor` reach the roles of a tenant created through sign-up
 * (`POST /tenant`, `createTenant`), as they reach the roles of a tenant the seed creates.
 */

const TENANT = { id: '11111111-1111-4111-8111-111111111111' } as ITenant;
const ADMIN = { id: 'role-admin', name: RolesEnum.ADMIN };
const EMPLOYEE = { id: 'role-employee', name: RolesEnum.EMPLOYEE };

@GauzyCorePlugin({
	permissions: [
		{ value: 'ACME_SHIPMENTS_VIEW', label: 'View shipments', defaultFor: [RolesEnum.ADMIN] },
		{ value: 'ACME_SHIPMENTS_AUDIT', label: 'Audit shipments' }
	]
})
class AcmeShipmentsPlugin {}

/** A platform permission EMPLOYEE does not hold by default, which a plugin also declares for EMPLOYEE. */
const SHARED_PERMISSION = PermissionsEnum.ORG_EXPENSES_EDIT;

@GauzyCorePlugin({
	permissions: [{ value: SHARED_PERMISSION, label: 'Edit expenses', defaultFor: [RolesEnum.EMPLOYEE] }]
})
class AcmeExpensesPlugin {}

const entityManager = { persist: jest.fn(), flush: jest.fn(async () => undefined) };

function buildRolePermissionService(held: Array<{ roleId: string; permission: string }> = []): RolePermissionService {
	const service = Object.create(RolePermissionService.prototype) as RolePermissionService;
	Object.assign(service, {
		_roleService: { findAll: jest.fn(async () => ({ items: [ADMIN, EMPLOYEE] })) },
		find: jest.fn(async () => held.map((row) => ({ ...row }))),
		typeOrmRepository: { save: jest.fn(async (rows: IRolePermission[]) => rows) },
		mikroOrmRepository: { getEntityManager: () => entityManager, create: (row: object) => row }
	});
	return service;
}

/** The rows sign-up wrote before plugin grants reached it: every platform permission, on per the role's defaults. */
function platformRowsOf(role: { id: string; name: RolesEnum }) {
	const { defaultEnabledPermissions } = DEFAULT_ROLE_PERMISSIONS.find((defaults) => defaults.role === role.name);
	return Object.values(PermissionsEnum).map((permission) => ({
		roleId: role.id,
		permission,
		enabled: defaultEnabledPermissions.includes(permission)
	}));
}

function rowsOf(rows: Array<{ roleId: string; permission: string; enabled: boolean }>) {
	return rows.map(({ roleId, permission, enabled }) => ({ roleId, permission, enabled }));
}

/**
 * `environment.demo` is read from `process.env.DEMO` once, when `@gauzy/config` loads, and Nx loads the committed
 * `.env.local` (DEMO=true) into a local test run: without pinning it, the written rows depend on that file.
 * Assigned directly rather than with `jest.replaceProperty`, which `jest.restoreAllMocks()` would undo.
 */
let savedEnvironmentDemo: boolean;

beforeAll(() => {
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
	savedEnvironmentDemo = environment.demo;
	environment.demo = false;
});

beforeEach(() => {
	jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
});

afterEach(() => {
	resetConfig();
	environment.demo = false;
});

afterAll(() => {
	jest.restoreAllMocks();
	environment.demo = savedEnvironmentDemo;
});

describe('RolePermissionService.updateRolesAndPermissions with plugin permissions', () => {
	it('writes exactly the platform rows when no loaded plugin declares a permission', async () => {
		const service = buildRolePermissionService();

		const rows = await service.updateRolesAndPermissions([TENANT]);

		expect(rowsOf(rows)).toEqual([...platformRowsOf(ADMIN), ...platformRowsOf(EMPLOYEE)]);
	});

	it('switches a loaded plugin permission on for the roles its defaultFor names and writes it for no other role', async () => {
		await defineConfig({ plugins: [AcmeShipmentsPlugin] });
		const service = buildRolePermissionService();

		const rows = await service.updateRolesAndPermissions([TENANT]);

		expect(rowsOf(rows)).toEqual([
			...platformRowsOf(ADMIN),
			{ roleId: ADMIN.id, permission: 'ACME_SHIPMENTS_VIEW', enabled: true },
			...platformRowsOf(EMPLOYEE)
		]);
	});

	it('writes a permission the platform and a loaded plugin both declare once, switched on for the named role', async () => {
		await defineConfig({ plugins: [AcmeExpensesPlugin] });
		const service = buildRolePermissionService();

		const rows = await service.updateRolesAndPermissions([TENANT]);

		const shared = rowsOf(rows).filter((row) => row.permission === SHARED_PERMISSION);
		const adminDefault = platformRowsOf(ADMIN).find((row) => row.permission === SHARED_PERMISSION);
		expect(shared).toEqual([adminDefault, { roleId: EMPLOYEE.id, permission: SHARED_PERMISSION, enabled: true }]);
		expect(rows).toHaveLength(2 * Object.values(PermissionsEnum).length);
	});

	it('does not write again a plugin grant an unfinished tenant already holds', async () => {
		await defineConfig({ plugins: [AcmeShipmentsPlugin] });
		const service = buildRolePermissionService([{ roleId: ADMIN.id, permission: 'ACME_SHIPMENTS_VIEW' }]);

		const rows = await service.updateRolesAndPermissions([TENANT], { onlyMissing: true });

		expect(rowsOf(rows)).toEqual([...platformRowsOf(ADMIN), ...platformRowsOf(EMPLOYEE)]);
	});

	it('in demo mode still writes no row of a denied permission and still writes a plugin grant', async () => {
		environment.demo = true;
		await defineConfig({ plugins: [AcmeShipmentsPlugin] });
		const service = buildRolePermissionService();

		const rows = await service.updateRolesAndPermissions([TENANT]);

		const written = rows.map((row) => row.permission);
		expect(written).not.toContain(PermissionsEnum.ACCESS_DELETE_ACCOUNT);
		expect(written).not.toContain(PermissionsEnum.ACCESS_DELETE_ALL_DATA);
		expect(rowsOf(rows)).toContainEqual({ roleId: ADMIN.id, permission: 'ACME_SHIPMENTS_VIEW', enabled: true });
	});

	it('persists the plugin grants through MikroORM as well', async () => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
		await defineConfig({ plugins: [AcmeShipmentsPlugin] });
		const service = buildRolePermissionService();

		const rows = await service.updateRolesAndPermissions([TENANT]);

		const persisted = entityManager.persist.mock.calls.map(([row]) => row);
		expect(rowsOf(persisted)).toEqual(rowsOf(rows));
		expect(persisted.every((row) => row.tenantId === TENANT.id)).toBe(true);
		expect(rowsOf(persisted)).toContainEqual({
			roleId: ADMIN.id,
			permission: 'ACME_SHIPMENTS_VIEW',
			enabled: true
		});
		expect(entityManager.flush).toHaveBeenCalledTimes(1);
	});
});
