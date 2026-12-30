/**
 * The permissions of the plugin, read the way the platform reads them: the seed that provisions a new tenant, with a
 * configured plugin list that holds this plugin.
 */
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./manufacturing.plugin').ManufacturingPlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import { environment } from '@gauzy/config';
import { IRole, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { MANUFACTURING_PERMISSION_CONTRIBUTIONS, ManufacturingPermissions } from './manufacturing.permissions';
import { ManufacturingPlugin } from './manufacturing.plugin';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);

const KEYS = [
	'MANUFACTURING_STRUCTURES_VIEW',
	'MANUFACTURING_STRUCTURES_EDIT',
	'MANUFACTURING_STRUCTURES_RELEASE',
	'MANUFACTURING_STRUCTURES_COST',
	'MANUFACTURING_COSTS_VIEW',
	'MANUFACTURING_DESIGNS_VIEW',
	'MANUFACTURING_DESIGNS_EDIT',
	'MANUFACTURING_SETTINGS_EDIT'
];

/** What each role of a new tenant is granted of the plugin's keys. */
const GRANTS_ON_A_NEW_TENANT: Record<RolesEnum, string[]> = {
	[RolesEnum.SUPER_ADMIN]: KEYS,
	[RolesEnum.ADMIN]: KEYS,
	[RolesEnum.MANAGER]: [
		'MANUFACTURING_STRUCTURES_VIEW',
		'MANUFACTURING_STRUCTURES_EDIT',
		'MANUFACTURING_COSTS_VIEW',
		'MANUFACTURING_DESIGNS_VIEW',
		'MANUFACTURING_DESIGNS_EDIT'
	],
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

describe('manufacturing permissions', () => {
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

	it('are contributed through the plugin, each labeled, grouped and described', () => {
		expect(getPermissionsFromPlugins([ManufacturingPlugin])).toEqual(MANUFACTURING_PERMISSION_CONTRIBUTIONS);
		expect(MANUFACTURING_PERMISSION_CONTRIBUTIONS.map((contribution) => contribution.value)).toEqual(KEYS);
		expect(Object.values(ManufacturingPermissions).map(String)).toEqual(KEYS);

		for (const contribution of MANUFACTURING_PERMISSION_CONTRIBUTIONS) {
			expect(contribution.label.length).toBeGreaterThan(0);
			expect(contribution.description?.length).toBeGreaterThan(0);
			expect(['GENERAL', 'ADMINISTRATION']).toContain(contribution.group);
		}
	});

	it('repeat no permission the platform already has', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(KEYS.filter((key) => builtIn.has(key))).toEqual([]);
	});

	it('give administrators all of them, managers what drafting needs, and nobody else any', async () => {
		const granted: Record<string, string[]> = Object.fromEntries(
			Object.values(RolesEnum).map((role) => [role, []])
		);
		const dataSource = {
			manager: {
				save: async (rows: Array<{ role: IRole; permission: string; enabled: boolean }>) => {
					const own = rows.filter((row) => row.enabled && KEYS.includes(row.permission));
					own.forEach((row) => granted[row.role.name].push(row.permission));
				}
			}
		};

		await createRolePermissions(dataSource as never, rolesOf(ACME), [ACME]);

		for (const permissions of Object.values(granted)) {
			permissions.sort((left, right) => KEYS.indexOf(left) - KEYS.indexOf(right));
		}
		expect(granted).toEqual(GRANTS_ON_A_NEW_TENANT);
	});
});
