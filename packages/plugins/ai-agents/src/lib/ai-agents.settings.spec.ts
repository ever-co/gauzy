/**
 * The plugin's settings, read through the platform settings store (`TenantSettingService.resolve`) with the setting
 * registry built from a configured plugin list that holds this plugin, over stored rows a stub answers per level.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./ai-agents.plugin').AiAgentsPlugin] })
}));

import { AI_AGENTS_SETTING_CONTRIBUTIONS, AI_AGENTS_SETTING_KEYS } from './ai-agents.settings';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');
type SettingServiceModule = typeof import('@gauzy/core/src/lib/tenant/tenant-setting/tenant-setting.service');
type CrudModule = typeof import('@gauzy/core/src/lib/core/crud/crud.service');
type OrmUtilities = typeof import('@gauzy/core/src/lib/core/utils');

// The kernel's entity graph loads first, as the core specs do, so the setting entity resolves its base classes.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { PluginSettingRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);
const { TenantSettingService } = jest.requireActual<SettingServiceModule>(
	'@gauzy/core/src/lib/tenant/tenant-setting/tenant-setting.service'
);
const { CrudService } = jest.requireActual<CrudModule>('@gauzy/core/src/lib/core/crud/crud.service');
const { MultiORMEnum } = jest.requireActual<OrmUtilities>('@gauzy/core/src/lib/core/utils');

const ACME = '7c1f4b80-0000-4000-8000-000000000201';
const ACME_EU = '7c1f4b80-0000-4000-8000-000000000202';
const ACME_US = '7c1f4b80-0000-4000-8000-000000000203';
const KEYS: string[] = Object.values(AI_AGENTS_SETTING_KEYS);

/** A stored row: tenant-wide when it names no organization. */
interface StoredRow {
	organizationId?: string;
	name: string;
	value: string;
}

/** The criteria of one level of the store: a tenant, and an organization unless the level is tenant-wide. */
interface LevelCriteria {
	tenantId?: unknown;
	organizationId?: unknown;
}

function isAtLevel(row: StoredRow, criteria: LevelCriteria): boolean {
	// The tenant-wide level asks for a null organization through an operator, not through an id.
	const organizationId = typeof criteria.organizationId === 'string' ? criteria.organizationId : undefined;
	return criteria.tenantId === ACME && row.organizationId === organizationId;
}

/** The value each setting resolves to for one organization of Acme, over the stored rows. */
async function valuesFor(organizationId: string, rows: StoredRow[]): Promise<Record<string, unknown>> {
	const registry = new PluginSettingRegistry();
	registry.onModuleInit();
	const service = new TenantSettingService({} as never, {} as never, registry);
	jest.spyOn(service, 'getSettings').mockImplementation(async (request) => {
		const atLevel = rows.filter((row) => isAtLevel(row, (request?.where ?? {}) as LevelCriteria));
		return Object.fromEntries(atLevel.map((row) => [row.name, row.value]));
	});
	const resolved = await service.resolve(KEYS, { tenantId: ACME, organizationId });
	return Object.fromEntries(KEYS.map((key) => [key, resolved[key]?.value]));
}

beforeEach(() => {
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
	jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
});

afterEach(() => {
	jest.restoreAllMocks();
});

describe('AI agents settings', () => {
	it('declares every setting per organization, described and readable', () => {
		expect(AI_AGENTS_SETTING_CONTRIBUTIONS.map(({ key }) => key)).toEqual(KEYS);
		for (const { scope, description, secret } of AI_AGENTS_SETTING_CONTRIBUTIONS) {
			expect(scope).toBe('ORGANIZATION');
			expect(description).toBeTruthy();
			expect(secret).toBeUndefined();
		}
	});

	it("resolves the defaults, and today's MCP server, for a tenant that set nothing", async () => {
		expect(await valuesFor(ACME_EU, [])).toEqual({
			'ai.maskedFields': undefined,
			'ai.webToolsEnabled': true,
			'ai.confirmationExpiryHours': 72,
			'ai.mcp.enabled': true,
			'ai.mcp.serverName': undefined,
			'ai.mcp.instructions': undefined,
			'ai.mcp.groups': undefined,
			'ai.mcp.previewByDefault': false,
			'ai.mcp.hideFailingTools': false
		});
	});

	it("reads an organization's own value, and the tenant's for the organizations that set none", async () => {
		const rows: StoredRow[] = [
			{ name: 'ai.maskedFields', value: 'Employee.iban,Payslip' },
			{ name: 'ai.webToolsEnabled', value: 'false' },
			{ name: 'ai.confirmationExpiryHours', value: '48' },
			{ name: 'ai.mcp.enabled', value: 'false' },
			{ organizationId: ACME_EU, name: 'ai.confirmationExpiryHours', value: '8' },
			{ organizationId: ACME_EU, name: 'ai.mcp.enabled', value: 'true' }
		];

		expect(await valuesFor(ACME_EU, rows)).toMatchObject({
			'ai.maskedFields': ['Employee.iban', 'Payslip'],
			'ai.webToolsEnabled': false,
			'ai.confirmationExpiryHours': 8,
			'ai.mcp.enabled': true
		});
		expect(await valuesFor(ACME_US, rows)).toMatchObject({
			'ai.maskedFields': ['Employee.iban', 'Payslip'],
			'ai.webToolsEnabled': false,
			'ai.confirmationExpiryHours': 48,
			'ai.mcp.enabled': false
		});
	});
});
