/**
 * The eight permissions of the plugin, read the way the platform reads them when it provisions a new tenant, with a
 * configured plugin list that holds this plugin.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => {
	const actual = jest.requireActual('@gauzy/config');
	const plugin = jest.requireActual('./ai-agents.plugin').AiAgentsPlugin;
	return { ...actual, getConfig: () => ({ ...actual.getConfig(), plugins: [plugin] }) };
});

import { environment } from '@gauzy/config';
import { IRole, ITenant, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { AiAgentsPlugin } from './ai-agents.plugin';
import { AiAgentsPermissions } from './ai-agents.permissions';

type SeedModule = typeof import('@gauzy/core/src/lib/role-permission/role-permission.seed');

// The kernel's entity graph loads first, as the core specs do, so the role permission entity resolves its relations.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { createRolePermissions } = jest.requireActual<SeedModule>(
	'@gauzy/core/src/lib/role-permission/role-permission.seed'
);

const KEYS = [
	'AI_AGENT_USE',
	'AI_AGENT_MANAGE',
	'AI_AGENT_PUBLISH',
	'AI_KNOWLEDGE_MANAGE',
	'AI_RUN_AUDIT',
	'AI_EVALUATION_MANAGE',
	'AI_BUDGET_MANAGE',
	'AI_MCP_SETTINGS_MANAGE'
];

/** What each role of a new tenant is granted of the eight keys. */
const GRANTS_ON_A_NEW_TENANT: Record<RolesEnum, string[]> = {
	[RolesEnum.SUPER_ADMIN]: KEYS,
	[RolesEnum.ADMIN]: KEYS,
	[RolesEnum.MANAGER]: ['AI_AGENT_USE', 'AI_AGENT_MANAGE', 'AI_KNOWLEDGE_MANAGE'],
	[RolesEnum.EMPLOYEE]: ['AI_AGENT_USE'],
	[RolesEnum.VIEWER]: [],
	[RolesEnum.DATA_ENTRY]: [],
	[RolesEnum.CANDIDATE]: [],
	[RolesEnum.INTERVIEWER]: []
};

const ACME = { id: '7c1f4b80-0000-4000-8000-000000000101', name: 'Acme' } as ITenant;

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

describe('AI agents permissions', () => {
	it('contributes the eight keys through the plugin, each labelled, grouped and described', () => {
		const contributions = getPermissionsFromPlugins([AiAgentsPlugin]);

		expect(contributions.map(({ value }) => value)).toEqual(KEYS);
		expect(Object.values(AiAgentsPermissions).map(String)).toEqual(KEYS);
		for (const { label, description, group } of contributions) {
			expect(label).toBeTruthy();
			expect(description).toBeTruthy();
			expect(['GENERAL', 'ADMINISTRATION']).toContain(group);
		}
	});

	it('collides with no permission the platform has, and leaves the two of the assistant alone', () => {
		const builtIn: string[] = Object.values(PermissionsEnum);

		expect(KEYS.filter((key) => builtIn.includes(key))).toEqual([]);
		expect(builtIn).toEqual(expect.arrayContaining(['AI_CHAT_ACCESS', 'AI_CHAT_SETTINGS']));
	});

	it('grants each role of a new tenant its own share of the keys', async () => {
		const granted = Object.fromEntries(Object.values(RolesEnum).map((role) => [role, [] as string[]]));
		const roles = Object.values(RolesEnum).map((name, index) => ({ id: `role-${index}`, name, tenant: ACME }));
		const save = async (rows: Array<{ role: IRole; permission: string; enabled: boolean }>) => {
			for (const { role, permission, enabled } of rows) {
				if (enabled && KEYS.includes(permission)) {
					granted[role.name].push(permission);
				}
			}
		};

		await createRolePermissions({ manager: { save } } as never, roles as IRole[], [ACME]);

		for (const role of Object.values(RolesEnum)) {
			expect([role, [...granted[role]].sort()]).toEqual([role, [...GRANTS_ON_A_NEW_TENANT[role]].sort()]);
		}
	});
});
