/**
 * The plugin's settings, read through the platform settings store (`TenantSettingService.resolve`) with the setting
 * registry built from a configured plugin list that holds this plugin, over stored rows a stub answers per level.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./integration-hub.plugin').IntegrationHubPlugin] })
}));

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { INTEGRATION_HUB_SETTING_KEYS } from '@gauzy/contracts';
import { getSettingsFromPlugins } from '@gauzy/plugin';
import { KeepOwnerDeactivationOffForExistingTenants1791000034190 } from './database/migrations/1791000034190-KeepOwnerDeactivationOffForExistingTenants';
import { IntegrationHubPlugin } from './integration-hub.plugin';
import { INTEGRATION_HUB_SETTING_CONTRIBUTIONS } from './integration-hub.settings';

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
const GLOBEX = '3a6c9e20-0000-4000-8000-000000000203';
const KEYS = Object.values(INTEGRATION_HUB_SETTING_KEYS);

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

/** The value each hub setting resolves to for Acme EU. */
async function resolvedValues(rows: StoredRow[]): Promise<Record<string, unknown>> {
	const resolved = await settingsStore(rows).resolve(KEYS, { tenantId: ACME, organizationId: ACME_EU });
	return Object.fromEntries(KEYS.map((key) => [key, resolved[key]?.value]));
}

afterEach(() => {
	jest.restoreAllMocks();
});

describe('integration hub settings', () => {
	it('declares every hub setting through the plugin, each described', () => {
		expect(getSettingsFromPlugins([IntegrationHubPlugin])).toEqual(INTEGRATION_HUB_SETTING_CONTRIBUTIONS);
		expect(INTEGRATION_HUB_SETTING_CONTRIBUTIONS.map((setting) => setting.key).sort()).toEqual([...KEYS].sort());
		for (const setting of INTEGRATION_HUB_SETTING_CONTRIBUTIONS) {
			expect(setting.description.length).toBeGreaterThan(0);
		}
	});

	it("resolves today's behaviour for a tenant that set nothing", async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);

		expect(await resolvedValues([])).toEqual({
			[INTEGRATION_HUB_SETTING_KEYS.DELIVERY_RETENTION_DAYS]: undefined,
			[INTEGRATION_HUB_SETTING_KEYS.INBOUND_RETENTION_DAYS]: 30,
			[INTEGRATION_HUB_SETTING_KEYS.CALL_LOG_RETENTION_DAYS]: 30,
			[INTEGRATION_HUB_SETTING_KEYS.DEAD_LETTER_DAYS]: 7,
			[INTEGRATION_HUB_SETTING_KEYS.API_LIMITS]: undefined,
			[INTEGRATION_HUB_SETTING_KEYS.GALLERY_OPENS_CATALOGUE]: false,
			[INTEGRATION_HUB_SETTING_KEYS.PAUSE_FAILING_SYNCS]: false,
			[INTEGRATION_HUB_SETTING_KEYS.STOP_ON_OWNER_DEACTIVATION]: true,
			[INTEGRATION_HUB_SETTING_KEYS.GEOCODING_ADAPTER]: undefined
		});
	});

	it('reads what an administrator stored, the two switches per organization and the rest for the tenant', async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		const limits = { allClients: { perDay: 100000 }, perKind: { AGENT: { perMinute: 60 } } };

		const values = await resolvedValues([
			{ tenantId: ACME, name: INTEGRATION_HUB_SETTING_KEYS.DELIVERY_RETENTION_DAYS, value: '30' },
			{ tenantId: ACME, name: INTEGRATION_HUB_SETTING_KEYS.API_LIMITS, value: JSON.stringify(limits) },
			{ tenantId: ACME, name: INTEGRATION_HUB_SETTING_KEYS.STOP_ON_OWNER_DEACTIVATION, value: 'false' },
			{
				tenantId: ACME,
				organizationId: ACME_EU,
				name: INTEGRATION_HUB_SETTING_KEYS.PAUSE_FAILING_SYNCS,
				value: 'true'
			},
			{
				tenantId: ACME,
				organizationId: ACME_EU,
				name: INTEGRATION_HUB_SETTING_KEYS.GALLERY_OPENS_CATALOGUE,
				value: 'true'
			}
		]);

		expect(values[INTEGRATION_HUB_SETTING_KEYS.DELIVERY_RETENTION_DAYS]).toBe(30);
		expect(values[INTEGRATION_HUB_SETTING_KEYS.API_LIMITS]).toEqual(limits);
		expect(values[INTEGRATION_HUB_SETTING_KEYS.STOP_ON_OWNER_DEACTIVATION]).toBe(false);
		expect(values[INTEGRATION_HUB_SETTING_KEYS.PAUSE_FAILING_SYNCS]).toBe(true);
		expect(values[INTEGRATION_HUB_SETTING_KEYS.GALLERY_OPENS_CATALOGUE]).toBe(true);
	});

	it('stops a connected account on owner deactivation for a tenant made later, and not for one that existed', async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		const directory = mkdtempSync(join(tmpdir(), 'integration-hub-settings-'));
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database: join(directory, 'settings.sqlite3'),
			logging: false
		});
		try {
			await dataSource.initialize();
			await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
			await dataSource.query(
				`CREATE TABLE "tenant_setting" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "channelId" varchar, "scope" varchar(16) NOT NULL DEFAULT ('TENANT'), "name" varchar NOT NULL, "value" varchar)`
			);
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [ACME]);
			const queryRunner = dataSource.createQueryRunner();
			await new KeepOwnerDeactivationOffForExistingTenants1791000034190().up(queryRunner);
			await queryRunner.release();
			const stored: StoredRow[] = await dataSource.query(
				`SELECT "tenantId", "name", "value" FROM "tenant_setting"`
			);
			const key = INTEGRATION_HUB_SETTING_KEYS.STOP_ON_OWNER_DEACTIVATION;

			const store = settingsStore(stored);
			const existingTenant = await store.resolve([key], { tenantId: ACME });
			const tenantMadeLater = await store.resolve([key], { tenantId: GLOBEX });

			expect(existingTenant[key].value).toBe(false);
			expect(tenantMadeLater[key].value).toBe(true);
		} finally {
			await dataSource.destroy();
			rmSync(directory, { recursive: true, force: true });
		}
	});
});
