/**
 * The plugin's settings, read through the platform settings store (`TenantSettingService.resolve`) with the setting
 * registry built from a configured plugin list that holds this plugin, over stored rows a stub answers per level.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./advanced-access.plugin').AdvancedAccessPlugin] })
}));

import { ADVANCED_ACCESS_SETTING_KEYS } from '@gauzy/contracts';
import { getSettingsFromPlugins } from '@gauzy/plugin';
import { AdvancedAccessPlugin } from './advanced-access.plugin';
import { ADVANCED_ACCESS_SETTING_CONTRIBUTIONS } from './advanced-access.settings';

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

const ACME = '3a6c9e20-0000-4000-8000-000000000201';
const ACME_EU = '3a6c9e20-0000-4000-8000-000000000202';
const KEYS: string[] = Object.values(ADVANCED_ACCESS_SETTING_KEYS);

/** A stored row: tenant-wide when it names no organization. */
interface StoredRow {
	tenantId: string;
	organizationId?: string;
	name: string;
	value: string;
}

/** The criteria of one level of the store: a tenant, and an organization unless the level is tenant-wide. */
interface LevelCriteria {
	tenantId?: unknown;
	organizationId?: unknown;
}

/** The organization a level reads, or none for the tenant-wide level, whose criteria asks for a null one. */
function organizationOf(criteria: LevelCriteria): string | undefined {
	if (typeof criteria.organizationId === 'string') {
		return criteria.organizationId;
	}
	return undefined;
}

function isAtLevel(row: StoredRow, criteria: LevelCriteria): boolean {
	const sameTenant = row.tenantId === criteria.tenantId;
	const sameOrganization = row.organizationId === organizationOf(criteria);
	return sameTenant && sameOrganization;
}

/** The settings store over stored rows, each level reading the rows of its tenant and organization. */
function settingsStore(rows: StoredRow[]) {
	jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
	const registry = new PluginSettingRegistry();
	registry.onModuleInit();
	const service = new TenantSettingService({} as never, {} as never, registry);
	jest.spyOn(service, 'getSettings').mockImplementation(async (request) => {
		const criteria = (request?.where ?? {}) as LevelCriteria;
		const atLevel = rows.filter((row) => isAtLevel(row, criteria));
		return Object.fromEntries(atLevel.map((row) => [row.name, row.value]));
	});
	return service;
}

/** The value each setting resolves to for Acme EU. */
async function resolvedValues(rows: StoredRow[]): Promise<Record<string, unknown>> {
	const resolved = await settingsStore(rows).resolve(KEYS, { tenantId: ACME, organizationId: ACME_EU });
	return Object.fromEntries(KEYS.map((key) => [key, resolved[key]?.value]));
}

beforeEach(() => {
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
	jest.restoreAllMocks();
});

describe('advanced access settings', () => {
	it('declares every setting through the plugin, each described and tenant-wide', () => {
		expect(getSettingsFromPlugins([AdvancedAccessPlugin])).toEqual(ADVANCED_ACCESS_SETTING_CONTRIBUTIONS);
		expect(ADVANCED_ACCESS_SETTING_CONTRIBUTIONS.map((setting) => setting.key)).toEqual(KEYS);
		for (const setting of ADVANCED_ACCESS_SETTING_CONTRIBUTIONS) {
			expect(setting.description.length).toBeGreaterThan(0);
			expect(setting.scope).toBe('TENANT');
			expect(setting.secret).toBeUndefined();
		}
	});

	it("resolves today's behaviour for a tenant that set nothing", async () => {
		expect(await resolvedValues([])).toEqual({
			[ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_ALLOWED_EXTENSIONS]: undefined,
			[ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_MAX_SIZE_MB]: undefined,
			[ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_STRIP_IMAGE_METADATA]: false,
			[ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_GUEST_RECORD_TYPES]: undefined,
			[ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_PUBLIC_FILE_ROLES]: undefined,
			[ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_PRIVATE_BY_DEFAULT]: false,
			[ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_PROTECT_CONFIRMED_ATTACHMENTS]: false,
			[ADVANCED_ACCESS_SETTING_KEYS.SECURITY_CONTACT]: undefined,
			[ADVANCED_ACCESS_SETTING_KEYS.IMPERSONATION_NOTIFY_TARGET]: true,
			[ADVANCED_ACCESS_SETTING_KEYS.SHARING_ENABLED]: true,
			[ADVANCED_ACCESS_SETTING_KEYS.LINKS_MAX_DAYS]: undefined,
			[ADVANCED_ACCESS_SETTING_KEYS.ROLES_REFUSE_DEACTIVATE_IN_USE]: false,
			[ADVANCED_ACCESS_SETTING_KEYS.KEYS_REQUIRE_EXPIRY]: false,
			[ADVANCED_ACCESS_SETTING_KEYS.KEYS_MAX_DAYS]: undefined,
			[ADVANCED_ACCESS_SETTING_KEYS.PRIVACY_ACCOUNT_DELETION_AS_ERASURE]: false
		});
	});

	it('reads what an administrator stored for the tenant', async () => {
		const contact = { contacts: ['mailto:security@example.com'], expiresAt: '2027-11-29T00:00:00.000Z' };

		const values = await resolvedValues([
			{ tenantId: ACME, name: ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_ALLOWED_EXTENSIONS, value: 'pdf,png' },
			{ tenantId: ACME, name: ADVANCED_ACCESS_SETTING_KEYS.SECURITY_CONTACT, value: JSON.stringify(contact) },
			{ tenantId: ACME, name: ADVANCED_ACCESS_SETTING_KEYS.SHARING_ENABLED, value: 'false' },
			{ tenantId: ACME, name: ADVANCED_ACCESS_SETTING_KEYS.KEYS_REQUIRE_EXPIRY, value: 'true' },
			{ tenantId: ACME, name: ADVANCED_ACCESS_SETTING_KEYS.KEYS_MAX_DAYS, value: '365' }
		]);

		expect(values[ADVANCED_ACCESS_SETTING_KEYS.UPLOAD_ALLOWED_EXTENSIONS]).toEqual(['pdf', 'png']);
		expect(values[ADVANCED_ACCESS_SETTING_KEYS.SECURITY_CONTACT]).toEqual(contact);
		expect(values[ADVANCED_ACCESS_SETTING_KEYS.SHARING_ENABLED]).toBe(false);
		expect(values[ADVANCED_ACCESS_SETTING_KEYS.KEYS_REQUIRE_EXPIRY]).toBe(true);
		expect(values[ADVANCED_ACCESS_SETTING_KEYS.KEYS_MAX_DAYS]).toBe(365);
	});
});
