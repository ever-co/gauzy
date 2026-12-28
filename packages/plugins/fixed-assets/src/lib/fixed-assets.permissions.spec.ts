/**
 * The eleven permissions of the plugin, read the way the platform reads them: the seed that provisions a new tenant,
 * the grants sign-up reads and the permission reload that runs on upgrade, with a configured plugin list that holds
 * this plugin.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./fixed-assets.plugin').FixedAssetsPlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import { QueryRunner } from 'typeorm';
import { environment } from '@gauzy/config';
import { IRole, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { FIXED_ASSETS_PERMISSION_CONTRIBUTIONS, FixedAssetsPermissions } from './fixed-assets.permissions';
import { FixedAssetsPlugin } from './fixed-assets.plugin';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');
type ReloadModule = typeof import('@gauzy/core/src/lib/role-permission/utils');
type GrantsModule = typeof import('@gauzy/core/src/lib/role-permission/provisioned-role-grants');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);
const { RolePermissionUtils } = jest.requireActual<ReloadModule>('@gauzy/core/src/lib/role-permission/utils');
const { getProvisionedGrants } = jest.requireActual<GrantsModule>(
	'@gauzy/core/src/lib/role-permission/provisioned-role-grants'
);

const GENERAL = [
	'FIXED_ASSETS_VIEW',
	'FIXED_ASSETS_EDIT',
	'FIXED_ASSET_CATEGORIES_EDIT',
	'FIXED_ASSET_MOVEMENTS_EDIT',
	'FIXED_ASSET_MAINTENANCE_EDIT',
	'FIXED_ASSET_AUDITS_RUN',
	'FIXED_ASSET_REPORTS_VIEW'
];
const ADMINISTRATION = [
	'FIXED_ASSETS_CONFIRM',
	'FIXED_ASSET_DEPRECIATION_POST',
	'FIXED_ASSET_REVALUATIONS_POST',
	'FIXED_ASSET_DISPOSALS_POST'
];
const KEYS = [...GENERAL, ...ADMINISTRATION];

/** What each role of a new tenant is granted of the eleven keys. */
const GRANTS_ON_A_NEW_TENANT: Record<RolesEnum, string[]> = {
	[RolesEnum.SUPER_ADMIN]: KEYS,
	[RolesEnum.ADMIN]: KEYS,
	[RolesEnum.MANAGER]: [
		'FIXED_ASSETS_VIEW',
		'FIXED_ASSET_MOVEMENTS_EDIT',
		'FIXED_ASSET_MAINTENANCE_EDIT',
		'FIXED_ASSET_AUDITS_RUN',
		'FIXED_ASSET_REPORTS_VIEW'
	],
	[RolesEnum.VIEWER]: [],
	[RolesEnum.DATA_ENTRY]: [],
	[RolesEnum.EMPLOYEE]: [],
	[RolesEnum.CANDIDATE]: [],
	[RolesEnum.INTERVIEWER]: []
};

const ACME: ITenant = { id: '3b5e7a10-0000-4000-8000-000000000001', name: 'Acme' } as ITenant;

/** The roles a tenant is provisioned with, each with an id of its own. */
function rolesOf(tenant: ITenant): IRole[] {
	return Object.values(RolesEnum).map((name, index) => ({ id: `role-${index}`, name, tenant }) as IRole);
}

/** The keys of the plugin that the seeded rows grant, per role name. */
function grantedPluginKeys(rows: Array<{ roleName: string; permission: string; enabled: boolean }>) {
	const granted: Record<string, string[]> = Object.fromEntries(Object.values(RolesEnum).map((role) => [role, []]));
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

describe('fixed assets permissions', () => {
	it('contributes the eleven keys through the plugin, each labelled and described', () => {
		expect(getPermissionsFromPlugins([FixedAssetsPlugin])).toEqual(FIXED_ASSETS_PERMISSION_CONTRIBUTIONS);
		expect(FIXED_ASSETS_PERMISSION_CONTRIBUTIONS.map(({ value }) => value)).toEqual(KEYS);
		expect(Object.values(FixedAssetsPermissions).map(String)).toEqual(KEYS);
		for (const { label, description } of FIXED_ASSETS_PERMISSION_CONTRIBUTIONS) {
			expect(label.length).toBeGreaterThan(0);
			expect(description.length).toBeGreaterThan(0);
		}
	});

	it('lists what confirms or posts under administration, apart from what only edits', () => {
		const keysOf = (group: string) =>
			FIXED_ASSETS_PERMISSION_CONTRIBUTIONS.filter((entry) => entry.group === group).map(({ value }) => value);

		expect(keysOf('GENERAL')).toEqual(GENERAL);
		expect(keysOf('ADMINISTRATION')).toEqual(ADMINISTRATION);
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
					for (const { role, permission, enabled } of rows) {
						saved.push({ roleName: role.name, permission, enabled });
					}
				}
			}
		};

		await createRolePermissions(dataSource as never, rolesOf(ACME), [ACME]);

		expect(grantedPluginKeys(saved)).toEqual(GRANTS_ON_A_NEW_TENANT);
	});

	it('grants the roles of a tenant that signs up the same, from the grants sign-up reads', () => {
		const granted = Object.values(RolesEnum).map((role) => {
			const grants = getProvisionedGrants(role);
			return [role, KEYS.filter((key) => grants.has(key))];
		});

		expect(Object.fromEntries(granted)).toEqual(GRANTS_ON_A_NEW_TENANT);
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
