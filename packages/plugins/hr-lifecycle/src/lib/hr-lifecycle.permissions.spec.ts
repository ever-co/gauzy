/**
 * The eighteen permissions of the plugin, read the way the platform reads them: the seed that provisions a new tenant
 * and the permission reload that runs on upgrade, both with a configured plugin list that holds this plugin.
 */
// The core barrel boots the whole application graph; the plugin needs its decorators and migration helpers only.
jest.mock('@gauzy/core', () => jest.requireActual('./testing/hr-core-stand-in').hrCoreStandIn());
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./hr-lifecycle.plugin').HrLifecyclePlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import { QueryRunner } from 'typeorm';
import { environment } from '@gauzy/config';
import { IRole, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { HrLifecyclePlugin } from './hr-lifecycle.plugin';
import { HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS, HrLifecyclePermissions } from './hr-lifecycle.permissions';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');
type ReloadModule = typeof import('@gauzy/core/src/lib/role-permission/utils');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);
const { RolePermissionUtils } = jest.requireActual<ReloadModule>('@gauzy/core/src/lib/role-permission/utils');

const KEYS = [
	'HR_RECORDS_VIEW',
	'HR_RECORDS_EDIT',
	'HR_PERSONAL_DATA_VIEW',
	'HR_PERSONAL_DATA_EDIT',
	'HR_BANK_DETAILS_VIEW',
	'HR_BANK_DETAILS_EDIT',
	'HR_EVENTS_EDIT',
	'HR_LIFECYCLE_MANAGE',
	'HR_DOCUMENTS_MANAGE',
	'HR_GRIEVANCES_INVESTIGATE',
	'HR_SETTLEMENTS_EDIT',
	'HR_SETTLEMENTS_CONFIRM',
	'HR_ORG_CHART_VIEW',
	'HR_REORG_PLAN',
	'HR_REPORTS_VIEW',
	'HR_SETTINGS_EDIT',
	'HR_ACCESS_LOG_VIEW',
	'HR_SELF_SERVICE'
];

/** What each role of a new tenant is granted of the eighteen keys. */
const GRANTS_ON_A_NEW_TENANT: Record<RolesEnum, string[]> = {
	[RolesEnum.SUPER_ADMIN]: KEYS,
	[RolesEnum.ADMIN]: KEYS,
	[RolesEnum.MANAGER]: ['HR_RECORDS_VIEW', 'HR_ORG_CHART_VIEW', 'HR_REPORTS_VIEW', 'HR_SELF_SERVICE'],
	[RolesEnum.VIEWER]: [],
	[RolesEnum.DATA_ENTRY]: [],
	[RolesEnum.EMPLOYEE]: ['HR_SELF_SERVICE'],
	[RolesEnum.CANDIDATE]: [],
	[RolesEnum.INTERVIEWER]: []
};

const ACME: ITenant = { id: '9e2f3a40-0000-4000-8000-000000000001', name: 'Acme' } as ITenant;

/** The roles a tenant is provisioned with, each with an id of its own. */
function rolesOf(tenant: ITenant): IRole[] {
	return Object.values(RolesEnum).map((name, index) => ({ id: `role-${index}`, name, tenant }) as IRole);
}

/** The keys of the plugin a seeded or reloaded row grants, per role name. */
function grantedPluginKeys(rows: Array<{ roleName: string; permission: string; enabled: boolean }>) {
	const granted: Record<string, string[]> = {};
	for (const role of Object.values(RolesEnum)) {
		granted[role] = [];
	}
	for (const row of rows) {
		const isPluginKey = KEYS.includes(row.permission);
		if (isPluginKey && row.enabled) {
			granted[row.roleName].push(row.permission);
		}
	}
	return granted;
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

describe('HR lifecycle permissions', () => {
	it('contributes the eighteen keys through the plugin, each labelled, grouped and described', () => {
		expect(getPermissionsFromPlugins([HrLifecyclePlugin])).toEqual(HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS);
		expect(HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS.map((contribution) => contribution.value)).toEqual(KEYS);
		expect(Object.values(HrLifecyclePermissions).map(String)).toEqual(KEYS);
		for (const contribution of HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS) {
			expect(contribution.label.length).toBeGreaterThan(0);
			expect(contribution.description.length).toBeGreaterThan(0);
			expect(['GENERAL', 'ADMINISTRATION']).toContain(contribution.group);
		}
	});

	it('collides with no permission the platform already has', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(KEYS.filter((key) => builtIn.has(key))).toEqual([]);
	});

	it('grants each role of a new tenant what the plan gives it', async () => {
		const saved: Array<{ roleName: string; permission: string; enabled: boolean }> = [];
		const dataSource = {
			manager: {
				save: async (rows: Array<{ role: IRole; permission: string; enabled: boolean }>) => {
					for (const row of rows) {
						saved.push({ roleName: row.role.name, permission: row.permission, enabled: row.enabled });
					}
				}
			}
		};

		await createRolePermissions(dataSource as never, rolesOf(ACME), [ACME]);

		expect(grantedPluginKeys(saved)).toEqual(GRANTS_ON_A_NEW_TENANT);
	});

	it('is not granted to an existing tenant by the permission reload, which grants the platform catalogue only', async () => {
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
