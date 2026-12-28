/**
 * The seventeen permissions of the plugin, read the way the platform reads them: the seed that provisions a new tenant
 * and the permission reload that runs on upgrade, both with a configured plugin list that holds this plugin.
 */
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./project-costing.plugin').ProjectCostingPlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import { QueryRunner } from 'typeorm';
import { environment } from '@gauzy/config';
import { IRole, ITenant, PermissionsEnum, PROJECT_COSTING_PERMISSIONS, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { PROJECT_COSTING_PERMISSION_CONTRIBUTIONS, ProjectCostingPermissions } from './project-costing.permissions';
import { ProjectCostingPlugin } from './project-costing.plugin';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');
type ReloadModule = typeof import('@gauzy/core/src/lib/role-permission/utils');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);
const { RolePermissionUtils } = jest.requireActual<ReloadModule>('@gauzy/core/src/lib/role-permission/utils');

const KEYS: string[] = Object.values(PROJECT_COSTING_PERMISSIONS);

/** What each role of a new tenant is granted of the seventeen keys. */
const GRANTS_ON_A_NEW_TENANT: Record<RolesEnum, string[]> = {
	[RolesEnum.SUPER_ADMIN]: KEYS,
	[RolesEnum.ADMIN]: KEYS,
	[RolesEnum.MANAGER]: ['PROJECT_BUDGETS_VIEW', 'PROJECT_ALLOCATIONS_VIEW', 'PROJECT_COSTING_REPORTS_VIEW'],
	[RolesEnum.VIEWER]: [],
	[RolesEnum.DATA_ENTRY]: [],
	[RolesEnum.EMPLOYEE]: [],
	[RolesEnum.CANDIDATE]: [],
	[RolesEnum.INTERVIEWER]: []
};

const ACME = { id: '65000000-0000-4000-8000-000000000001', name: 'Acme' } as ITenant;

/** The roles a tenant is provisioned with, each with an id of its own. */
function rolesOf(tenant: ITenant): IRole[] {
	return Object.values(RolesEnum).map((name, index) => ({ id: `role-${index}`, name, tenant }) as IRole);
}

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

describe('project costing permissions', () => {
	it('contributes the seventeen keys through the plugin, each labeled, grouped and described', () => {
		expect(getPermissionsFromPlugins([ProjectCostingPlugin])).toEqual(PROJECT_COSTING_PERMISSION_CONTRIBUTIONS);
		expect(PROJECT_COSTING_PERMISSION_CONTRIBUTIONS.map((contribution) => contribution.value)).toEqual(KEYS);
		expect(Object.values(ProjectCostingPermissions).map(String)).toEqual(KEYS);
		expect(KEYS).toHaveLength(17);
		for (const contribution of PROJECT_COSTING_PERMISSION_CONTRIBUTIONS) {
			expect(contribution.label.length).toBeGreaterThan(0);
			expect(contribution.description?.length).toBeGreaterThan(0);
			expect(['GENERAL', 'ADMINISTRATION']).toContain(contribution.group);
		}
	});

	it('repeats no permission the platform already has', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(KEYS.filter((key) => builtIn.has(key))).toEqual([]);
	});

	it('grants administrators all of them, managers the three that read plans, and nobody else any', async () => {
		const granted: Record<string, string[]> = Object.fromEntries(
			Object.values(RolesEnum).map((role) => [role, []])
		);
		const dataSource = {
			manager: {
				save: async (rows: Array<{ role: IRole; permission: string; enabled: boolean }>) => {
					rows.filter((row) => row.enabled && KEYS.includes(row.permission)).forEach((row) =>
						granted[row.role.name].push(row.permission)
					);
				}
			}
		};

		await createRolePermissions(dataSource as never, rolesOf(ACME), [ACME]);

		for (const permissions of Object.values(granted)) {
			permissions.sort((left, right) => KEYS.indexOf(left) - KEYS.indexOf(right));
		}
		expect(granted).toEqual(GRANTS_ON_A_NEW_TENANT);
	});

	it('gives an existing tenant none of them: the reload inserts missing platform grants only', async () => {
		const roles = rolesOf(ACME);
		const insertedValues: unknown[] = [];
		const query = async (sql: string, parameters: unknown[] = []) => {
			if (sql.startsWith('INSERT')) {
				insertedValues.push(...parameters);
				return [];
			}
			if (sql.includes('role_permission')) {
				return [];
			}
			if (sql.includes('"role"')) {
				return roles;
			}
			return [ACME];
		};
		const queryRunner = { dataSource: { options: { type: 'better-sqlite3' }, manager: { query } } };

		await RolePermissionUtils.migrateRolePermissions(queryRunner as unknown as QueryRunner);

		expect(insertedValues).toContain(PermissionsEnum.ALL_ORG_VIEW);
		expect(KEYS.filter((key) => insertedValues.includes(key))).toEqual([]);
	});
});
