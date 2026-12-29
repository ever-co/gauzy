/**
 * What the roles of a tenant hold of the plugin's permissions, read the way the platform reads them: the seed that
 * provisions a new tenant and the permission reload that runs on upgrade, both with a configured plugin list that
 * holds this plugin.
 */
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./accounting.plugin').AccountingPlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import { QueryRunner } from 'typeorm';
import { environment } from '@gauzy/config';
import { IRole, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { AccountingPermissions } from './accounting.permissions';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');
type ReloadModule = typeof import('@gauzy/core/src/lib/role-permission/utils');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);
const { RolePermissionUtils } = jest.requireActual<ReloadModule>('@gauzy/core/src/lib/role-permission/utils');

interface SavedGrant {
	role: IRole;
	permission: string;
	enabled: boolean;
}

const KEYS = Object.values(AccountingPermissions).map(String);

/** What each role of a new tenant is granted of the thirteen keys. */
const GRANTS_ON_A_NEW_TENANT: Record<RolesEnum, string[]> = {
	[RolesEnum.SUPER_ADMIN]: KEYS,
	[RolesEnum.ADMIN]: KEYS,
	[RolesEnum.MANAGER]: ['ANALYTIC_DIMENSION_VIEW'],
	[RolesEnum.VIEWER]: [],
	[RolesEnum.DATA_ENTRY]: [],
	[RolesEnum.EMPLOYEE]: ['ANALYTIC_DIMENSION_VIEW'],
	[RolesEnum.CANDIDATE]: [],
	[RolesEnum.INTERVIEWER]: []
};

const ACME = { id: '3a6c9e20-0000-4000-8000-000000000201', name: 'Acme' } as ITenant;

/** The roles a tenant is provisioned with, each with an id of its own. */
const ROLES = Object.values(RolesEnum).map(
	(name, index) => ({ id: `role-${index}`, name, tenant: ACME }) as unknown as IRole
);

let savedDemo: boolean;

beforeAll(() => {
	savedDemo = environment.demo;
	environment.demo = false;
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterAll(() => {
	environment.demo = savedDemo;
	jest.restoreAllMocks();
});

describe('accounting permission grants', () => {
	it('gives each role of a new tenant the keys the contribution names it for, and no other', async () => {
		const saved: SavedGrant[] = [];
		const dataSource = { manager: { save: async (rows: SavedGrant[]) => saved.push(...rows) } };

		await createRolePermissions(dataSource as never, ROLES, [ACME]);

		const granted = Object.fromEntries(
			ROLES.map((role) => [
				role.name,
				saved
					.filter((row) => row.role === role && row.enabled && KEYS.includes(row.permission))
					.map((row) => row.permission)
			])
		);
		expect(granted).toEqual(GRANTS_ON_A_NEW_TENANT);
	});

	it('gives an existing tenant none of them on a permission reload, which adds the missing platform grants only', async () => {
		const inserted: unknown[] = [];
		const query = async (sql: string, parameters: unknown[] = []) => {
			if (sql.startsWith('INSERT')) {
				inserted.push(...parameters);
				return [];
			}
			if (sql.includes('role_permission')) {
				return [];
			}
			return sql.includes('"role"') ? ROLES : [ACME];
		};
		const queryRunner = { dataSource: { options: { type: 'better-sqlite3' }, manager: { query } } };

		await RolePermissionUtils.migrateRolePermissions(queryRunner as unknown as QueryRunner);

		expect(inserted).toContain(PermissionsEnum.ALL_ORG_VIEW);
		expect(KEYS.filter((key) => inserted.includes(key))).toEqual([]);
	});
});
