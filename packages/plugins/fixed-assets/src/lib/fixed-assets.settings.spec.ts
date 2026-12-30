/**
 * The plugin's settings, read through the platform settings store (`TenantSettingService.resolve`) with the setting
 * registry built from a configured plugin list that holds this plugin, over stored rows a stub answers per level.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./fixed-assets.plugin').FixedAssetsPlugin] })
}));

import { ID } from '@gauzy/contracts';
import { getSettingsFromPlugins } from '@gauzy/plugin';
import { FixedAssetsPlugin } from './fixed-assets.plugin';
import { FIXED_ASSETS_SETTING_CONTRIBUTIONS, FixedAssetsSettingKeys } from './fixed-assets.settings';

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

const ACME = '3b5e7a10-0000-4000-8000-000000000101';
const GLOBEX = '3b5e7a10-0000-4000-8000-000000000102';
const ACME_PARIS = '3b5e7a10-0000-4000-8000-000000000103';
const ACME_LYON = '3b5e7a10-0000-4000-8000-000000000104';
const KEYS: string[] = Object.values(FixedAssetsSettingKeys);

const DEFAULTS = {
	'fixedAssets.automaticPosting': false,
	'fixedAssets.journalGrouping': 'PER_RUN',
	'fixedAssets.lockedPeriodHandling': 'SKIP',
	'fixedAssets.acknowledgementEscalationDays': 5,
	'fixedAssets.idleDays': 90
};

/** A stored row: tenant-wide when it names no organization. */
interface StoredRow {
	tenantId: ID;
	organizationId?: ID;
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

/** The value each setting resolves to for an organization, over the stored rows. */
async function resolvedFor(organizationId: ID, rows: StoredRow[]): Promise<Record<string, unknown>> {
	jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
	const registry = new PluginSettingRegistry();
	registry.onModuleInit();
	const store = new TenantSettingService({} as never, {} as never, registry);
	jest.spyOn(store, 'getSettings').mockImplementation(async (request) => {
		const criteria = (request?.where ?? {}) as LevelCriteria;
		const atLevel = rows.filter(
			(row) => row.tenantId === criteria.tenantId && row.organizationId === organizationOf(criteria)
		);
		return Object.fromEntries(atLevel.map((row) => [row.name, row.value]));
	});

	const resolved = await store.resolve(KEYS, { tenantId: ACME, organizationId });
	return Object.fromEntries(KEYS.map((key) => [key, resolved[key]?.value]));
}

afterEach(() => jest.restoreAllMocks());

describe('fixed assets settings', () => {
	it('declares every setting through the plugin, each described and per organization', () => {
		expect(getSettingsFromPlugins([FixedAssetsPlugin])).toEqual(FIXED_ASSETS_SETTING_CONTRIBUTIONS);
		expect(FIXED_ASSETS_SETTING_CONTRIBUTIONS.map(({ key }) => key)).toEqual(KEYS);
		for (const { key, scope, description, secret } of FIXED_ASSETS_SETTING_CONTRIBUTIONS) {
			expect({ key, scope, secret }).toEqual({ key, scope: 'ORGANIZATION', secret: undefined });
			expect(description.length).toBeGreaterThan(0);
		}
	});

	it('posts nothing on its own for an organization that set nothing', async () => {
		expect(await resolvedFor(ACME_PARIS, [])).toEqual(DEFAULTS);
	});

	it('gives each organization its own values, and the others the defaults', async () => {
		const rows: StoredRow[] = [
			{
				tenantId: ACME,
				organizationId: ACME_PARIS,
				name: FixedAssetsSettingKeys.automaticPosting,
				value: 'true'
			},
			{
				tenantId: ACME,
				organizationId: ACME_PARIS,
				name: FixedAssetsSettingKeys.lockedPeriodHandling,
				value: 'POST_ON_FIRST_OPEN_DAY'
			},
			{ tenantId: ACME, organizationId: ACME_PARIS, name: FixedAssetsSettingKeys.idleDays, value: '30' },
			{ tenantId: GLOBEX, name: FixedAssetsSettingKeys.automaticPosting, value: 'true' }
		];

		expect(await resolvedFor(ACME_PARIS, rows)).toEqual({
			...DEFAULTS,
			'fixedAssets.automaticPosting': true,
			'fixedAssets.lockedPeriodHandling': 'POST_ON_FIRST_OPEN_DAY',
			'fixedAssets.idleDays': 30
		});
		expect(await resolvedFor(ACME_LYON, rows)).toEqual(DEFAULTS);
	});

	it("takes the tenant's value for an organization without its own", async () => {
		const rows: StoredRow[] = [
			{ tenantId: ACME, name: FixedAssetsSettingKeys.acknowledgementEscalationDays, value: '10' },
			{
				tenantId: ACME,
				organizationId: ACME_LYON,
				name: FixedAssetsSettingKeys.acknowledgementEscalationDays,
				value: '2'
			}
		];

		const paris = await resolvedFor(ACME_PARIS, rows);
		const lyon = await resolvedFor(ACME_LYON, rows);

		expect(paris[FixedAssetsSettingKeys.acknowledgementEscalationDays]).toBe(10);
		expect(lyon[FixedAssetsSettingKeys.acknowledgementEscalationDays]).toBe(2);
	});
});
