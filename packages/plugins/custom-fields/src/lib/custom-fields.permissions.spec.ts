/**
 * The eight permissions of the plugin, read the way the platform reads them: the seed that provisions a new tenant
 * and the permission reload that runs on upgrade, both with a configured plugin list that holds this plugin.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./custom-fields.plugin').CustomFieldsPlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import { QueryRunner } from 'typeorm';
import { environment } from '@gauzy/config';
import { CUSTOM_FIELD_PERMISSIONS, IRole, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { CUSTOM_FIELDS_PERMISSION_CONTRIBUTIONS, CustomFieldsPermissions } from './custom-fields.permissions';
import { CustomFieldsPlugin } from './custom-fields.plugin';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');
type ReloadModule = typeof import('@gauzy/core/src/lib/role-permission/utils');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);
const { RolePermissionUtils } = jest.requireActual<ReloadModule>('@gauzy/core/src/lib/role-permission/utils');

const KEYS: string[] = Object.values(CUSTOM_FIELD_PERMISSIONS);

/** What each role of a new tenant is granted of the eight keys. */
const GRANTS_ON_A_NEW_TENANT: Record<RolesEnum, string[]> = {
	[RolesEnum.SUPER_ADMIN]: KEYS,
	[RolesEnum.ADMIN]: KEYS.filter((key) => key !== 'CUSTOM_FIELD_SCRIPTS_MANAGE'),
	[RolesEnum.MANAGER]: ['CUSTOM_FIELD_HISTORY_VIEW', 'RECORD_TEMPLATES_SHARE'],
	[RolesEnum.VIEWER]: [],
	[RolesEnum.DATA_ENTRY]: [],
	[RolesEnum.EMPLOYEE]: [],
	[RolesEnum.CANDIDATE]: [],
	[RolesEnum.INTERVIEWER]: []
};

const ACME = { id: '3a6c9e20-0000-4000-8000-000000000101', name: 'Acme' } as ITenant;

/** The roles a tenant is provisioned with, each with an id of its own. */
function rolesOf(tenant: ITenant): IRole[] {
	return Object.values(RolesEnum).map((name, index) => ({ id: `role-${index}`, name, tenant }) as IRole);
}

describe('custom fields permissions', () => {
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

	it('contributes the eight keys through the plugin, each labelled, grouped and described', () => {
		expect(getPermissionsFromPlugins([CustomFieldsPlugin])).toEqual(CUSTOM_FIELDS_PERMISSION_CONTRIBUTIONS);
		expect(CUSTOM_FIELDS_PERMISSION_CONTRIBUTIONS.map(({ value }) => value)).toEqual(KEYS);
		expect(Object.values(CustomFieldsPermissions)).toEqual(KEYS);
		expect(KEYS).toHaveLength(8);
		for (const { label, group, description } of CUSTOM_FIELDS_PERMISSION_CONTRIBUTIONS) {
			expect(label).toBeTruthy();
			expect(description).toBeTruthy();
			expect(['GENERAL', 'ADMINISTRATION']).toContain(group);
		}
	});

	it('collides with no permission the platform already has', () => {
		const builtIn: string[] = Object.values(PermissionsEnum);

		expect(KEYS.filter((key) => builtIn.includes(key))).toEqual([]);
	});

	it('grants each role of a new tenant its defaults, scripts to super admins only', async () => {
		const granted = Object.fromEntries(Object.values(RolesEnum).map((role) => [role, [] as string[]]));
		const save = async (rows: Array<{ role: IRole; permission: string; enabled: boolean }>) => {
			for (const { role, permission, enabled } of rows) {
				if (enabled && KEYS.includes(permission)) {
					granted[role.name].push(permission);
				}
			}
		};

		await createRolePermissions({ manager: { save } } as never, rolesOf(ACME), [ACME]);

		const inKeyOrder = Object.entries(granted).map(([role, keys]) => [
			role,
			KEYS.filter((key) => keys.includes(key))
		]);
		expect(Object.fromEntries(inKeyOrder)).toEqual(GRANTS_ON_A_NEW_TENANT);
	});

	it('is not granted to an existing tenant by the permission reload, which inserts platform grants only', async () => {
		const inserted: unknown[] = [];
		const query = async (sql: string, parameters: unknown[] = []) => {
			if (sql.startsWith('INSERT')) {
				inserted.push(...parameters);
				return [];
			}
			if (sql.includes('role_permission')) {
				return [];
			}
			return sql.includes('"role"') ? rolesOf(ACME) : [ACME];
		};
		const queryRunner = { dataSource: { options: { type: 'better-sqlite3' }, manager: { query } } };

		await RolePermissionUtils.migrateRolePermissions(queryRunner as unknown as QueryRunner);

		expect(inserted).toContain(PermissionsEnum.ALL_ORG_VIEW);
		expect(KEYS.filter((key) => inserted.includes(key))).toEqual([]);
	});
});
