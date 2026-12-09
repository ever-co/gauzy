/**
 * The nine permissions of the plugin, read the way the platform reads them: the seed that provisions a new tenant and
 * the permission reload that runs on upgrade, both with a configured plugin list that holds this plugin.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./integration-hub.plugin').IntegrationHubPlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import { QueryRunner } from 'typeorm';
import { environment } from '@gauzy/config';
import { IRole, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { IntegrationHubPlugin } from './integration-hub.plugin';
import { INTEGRATION_HUB_PERMISSION_CONTRIBUTIONS, IntegrationHubPermissions } from './integration-hub.permissions';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');
type ReloadModule = typeof import('@gauzy/core/src/lib/role-permission/utils');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);
const { RolePermissionUtils } = jest.requireActual<ReloadModule>('@gauzy/core/src/lib/role-permission/utils');

const KEYS = [
	'INTEGRATION_HUB_VIEW',
	'INTEGRATION_CONNECTOR_MANAGE',
	'INTEGRATION_SYNC_MANAGE',
	'INTEGRATION_LOG_VIEW',
	'INTEGRATION_OAUTH_APP_MANAGE',
	'INTEGRATION_CONNECTED_ACCOUNT_CONNECT',
	'INTEGRATION_INBOUND_ENDPOINT_MANAGE',
	'INTEGRATION_STORAGE_TARGET_MANAGE',
	'INTEGRATION_API_LIMITS_MANAGE'
];

/** What each role of a new tenant is granted of the nine keys. */
const GRANTS_ON_A_NEW_TENANT: Record<RolesEnum, string[]> = {
	[RolesEnum.SUPER_ADMIN]: KEYS,
	[RolesEnum.ADMIN]: KEYS,
	[RolesEnum.MANAGER]: ['INTEGRATION_HUB_VIEW', 'INTEGRATION_SYNC_MANAGE'],
	[RolesEnum.VIEWER]: [],
	[RolesEnum.DATA_ENTRY]: [],
	[RolesEnum.EMPLOYEE]: ['INTEGRATION_CONNECTED_ACCOUNT_CONNECT'],
	[RolesEnum.CANDIDATE]: [],
	[RolesEnum.INTERVIEWER]: []
};

const ACME: ITenant = { id: '3a6c9e20-0000-4000-8000-000000000101', name: 'Acme' } as ITenant;

/** The roles a tenant is provisioned with, each with an id of its own. */
function rolesOf(tenant: ITenant): IRole[] {
	return Object.values(RolesEnum).map((name, index) => ({ id: `role-${index}`, name, tenant }) as IRole);
}

/** The keys of the plugin a seeded row grants, per role name. */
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

describe('integration hub permissions', () => {
	it('contributes the nine keys through the plugin, each labelled, grouped and described', () => {
		expect(getPermissionsFromPlugins([IntegrationHubPlugin])).toEqual(INTEGRATION_HUB_PERMISSION_CONTRIBUTIONS);
		expect(INTEGRATION_HUB_PERMISSION_CONTRIBUTIONS.map((contribution) => contribution.value)).toEqual(KEYS);
		expect(Object.values(IntegrationHubPermissions).map(String)).toEqual(KEYS);
		for (const contribution of INTEGRATION_HUB_PERMISSION_CONTRIBUTIONS) {
			expect(contribution.label.length).toBeGreaterThan(0);
			expect(contribution.description.length).toBeGreaterThan(0);
			expect(contribution.group).toBe('GENERAL');
		}
	});

	it('collides with no permission the platform already has, and leaves the webhook and integration keys alone', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(KEYS.filter((key) => builtIn.has(key))).toEqual([]);
		expect(builtIn.has(PermissionsEnum.WEBHOOKS_EDIT)).toBe(true);
		expect(builtIn.has(PermissionsEnum.INTEGRATION_ADD)).toBe(true);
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

	it('is not granted to an existing tenant by the permission reload, which inserts missing platform grants only', async () => {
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
