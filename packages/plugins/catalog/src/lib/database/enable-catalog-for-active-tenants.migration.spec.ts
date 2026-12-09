/**
 * The data step that switches `FEATURE_CATALOG` on for the tenants that use the catalogue, run on a real
 * better-sqlite3 database before the catalogue routes start reading the code.
 *
 * `@gauzy/core` is replaced by its migration helpers module, which is what the migration imports from it: the
 * barrel boots the whole application. The feature, toggle and tenant tables carry the columns of the platform's
 * own SQLite schema that the step reads and writes.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { DataSource, MigrationInterface } from 'typeorm';
import { CreateCatalogTables1791000000100 } from './migrations/1791000000100-CreateCatalogTables';
import {
	CATALOG_DATA_TABLES,
	EnableCatalogForActiveTenants1791000022140
} from './migrations/1791000022140-EnableCatalogForActiveTenants';

const CATALOG_FEATURE = 'aa000000-0000-4000-8000-000000000001';
const ORDER_FEATURE = 'aa000000-0000-4000-8000-000000000002';
const ACME = 'bb000000-0000-4000-8000-000000000001';
const GLOBEX = 'bb000000-0000-4000-8000-000000000002';
const BLUEBELL = 'bb000000-0000-4000-8000-000000000003';
const ACME_STORE = 'cc000000-0000-4000-8000-000000000001';

/** The columns each catalogue table requires beside its id and tenant. */
const REQUIRED_COLUMNS: Record<string, string[]> = {
	collection: ['name', 'slug'],
	collection_channel: ['collectionId', 'channelId'],
	collection_product: ['collectionId', 'productId'],
	collection_variant: ['collectionId', 'variantId'],
	product_channel: ['productId', 'channelId'],
	product_variant_channel: ['variantId', 'channelId'],
	product_relation: ['productId', 'relatedProductId'],
	product_variant_media: ['variantId', 'imageAssetId'],
	tag_product_variant: ['productVariantId', 'tagId']
};

interface IToggleRow {
	tenantId: string;
	organizationId: string | null;
	featureId: string;
	isEnabled: number;
	deletedAt: string | null;
}

describe('EnableCatalogForActiveTenants1791000022140 (SQLite)', () => {
	let dataSource: DataSource;

	async function run(direction: 'up' | 'down', migration: MigrationInterface): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await migration[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	}

	async function createPlatformTables(): Promise<void> {
		await dataSource.query(
			`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "deletedAt" datetime)`
		);
		await dataSource.query(
			`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "name" varchar NOT NULL, "code" varchar NOT NULL, "isPaid" boolean NOT NULL DEFAULT (0), "description" varchar, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, "parentId" varchar)`
		);
		await dataSource.query(
			`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "organizationId" varchar, "isEnabled" boolean NOT NULL DEFAULT (1), "featureId" varchar NOT NULL, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "deletedAt" datetime, "archivedAt" datetime)`
		);
	}

	async function insertTenant(id: string, name: string): Promise<void> {
		await dataSource.query(`INSERT INTO "tenant" ("id", "name") VALUES (?, ?)`, [id, name]);
	}

	async function insertFeature(id: string, code: string): Promise<void> {
		await dataSource.query(`INSERT INTO "feature" ("id", "name", "code", "link") VALUES (?, ?, ?, ?)`, [
			id,
			code,
			code,
			'settings/features'
		]);
	}

	async function insertToggle(
		tenantId: string,
		featureId: string,
		isEnabled: boolean,
		options: { organizationId?: string; deletedAt?: string } = {}
	): Promise<void> {
		await dataSource.query(
			`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES (?, ?, ?, ?, ?, ?)`,
			[
				randomUUID(),
				tenantId,
				options.organizationId ?? null,
				featureId,
				Number(isEnabled),
				options.deletedAt ?? null
			]
		);
	}

	/** Writes one row of a catalogue table for the tenant, its required columns filled with placeholders. */
	async function insertCatalogRow(table: string, tenantId: string, deletedAt: string | null = null): Promise<void> {
		const required = REQUIRED_COLUMNS[table];
		const columns = ['id', 'tenantId', 'deletedAt', ...required].map((column) => `"${column}"`).join(', ');
		const values = [randomUUID(), tenantId, deletedAt, ...required.map(() => randomUUID())];
		const placeholders = values.map(() => '?').join(', ');

		await dataSource.query(`INSERT INTO "${table}" (${columns}) VALUES (${placeholders})`, values);
	}

	async function togglesOf(tenantId: string, featureId: string = CATALOG_FEATURE): Promise<IToggleRow[]> {
		return dataSource.query(
			`SELECT "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt" FROM "feature_organization" WHERE "tenantId" = ? AND "featureId" = ? ORDER BY "organizationId", "deletedAt"`,
			[tenantId, featureId]
		);
	}

	async function allToggles(): Promise<unknown[]> {
		return dataSource.query(`SELECT * FROM "feature_organization" ORDER BY "id"`);
	}

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', logging: false });
		await dataSource.initialize();
		// The catalogue tables reference core tables (product, channel, image_asset, ...) this fixture does not hold.
		await dataSource.query(`PRAGMA foreign_keys = OFF`);
		await run('up', new CreateCatalogTables1791000000100());
		await createPlatformTables();
		await insertFeature(CATALOG_FEATURE, 'FEATURE_CATALOG');
		await insertFeature(ORDER_FEATURE, 'FEATURE_ORDER');
		await insertTenant(ACME, 'Acme');
		await insertTenant(GLOBEX, 'Globex');
		await insertTenant(BLUEBELL, 'Bluebell');
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	it('switches on the tenant-wide and organization toggles of a tenant that holds catalogue rows', async () => {
		await insertCatalogRow('product_channel', ACME);
		await insertToggle(ACME, CATALOG_FEATURE, false);
		await insertToggle(ACME, CATALOG_FEATURE, false, { organizationId: ACME_STORE });

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(ACME)).resolves.toEqual([
			{ tenantId: ACME, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null },
			{ tenantId: ACME, organizationId: ACME_STORE, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null }
		]);
	});

	it('gives a tenant that holds catalogue rows and no toggle a tenant-wide toggle, on', async () => {
		await insertCatalogRow('collection', GLOBEX);

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(GLOBEX)).resolves.toEqual([
			{ tenantId: GLOBEX, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null }
		]);
	});

	it.each(CATALOG_DATA_TABLES)('counts a row of %s as catalogue use', async (table) => {
		await insertCatalogRow(table, GLOBEX);
		await insertToggle(GLOBEX, CATALOG_FEATURE, false);

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(GLOBEX)).resolves.toEqual([
			{ tenantId: GLOBEX, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null }
		]);
	});

	it('counts a soft-deleted catalogue row, which the tenant can still restore through the routes', async () => {
		await insertCatalogRow('collection', GLOBEX, '2026-01-01 00:00:00');
		await insertToggle(GLOBEX, CATALOG_FEATURE, false);

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(GLOBEX)).resolves.toEqual([
			{ tenantId: GLOBEX, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null }
		]);
	});

	it('writes a live tenant-wide toggle beside a soft-deleted one and leaves the deleted one as it was', async () => {
		await insertCatalogRow('collection', GLOBEX);
		await insertToggle(GLOBEX, CATALOG_FEATURE, false, { deletedAt: '2026-01-01 00:00:00' });

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(GLOBEX)).resolves.toEqual([
			{ tenantId: GLOBEX, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null },
			{
				tenantId: GLOBEX,
				organizationId: null,
				featureId: CATALOG_FEATURE,
				isEnabled: 0,
				deletedAt: '2026-01-01 00:00:00'
			}
		]);
	});

	it('leaves the toggle that is off on a tenant without catalogue rows exactly as it is', async () => {
		await insertCatalogRow('collection', GLOBEX);
		await insertToggle(BLUEBELL, CATALOG_FEATURE, false);

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(BLUEBELL)).resolves.toEqual([
			{ tenantId: BLUEBELL, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 0, deletedAt: null }
		]);
	});

	it('gives a live tenant without catalogue rows and without a tenant-wide toggle the default, on', async () => {
		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(BLUEBELL)).resolves.toEqual([
			{ tenantId: BLUEBELL, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null }
		]);
	});

	it('keeps the organization toggle that is off beside the tenant-wide default it writes', async () => {
		await insertToggle(BLUEBELL, CATALOG_FEATURE, false, { organizationId: ACME_STORE });

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(BLUEBELL)).resolves.toEqual([
			{ tenantId: BLUEBELL, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null },
			{
				tenantId: BLUEBELL,
				organizationId: ACME_STORE,
				featureId: CATALOG_FEATURE,
				isEnabled: 0,
				deletedAt: null
			}
		]);
	});

	it('writes no toggle for a soft-deleted tenant without catalogue rows', async () => {
		await dataSource.query(`UPDATE "tenant" SET "deletedAt" = ? WHERE "id" = ?`, ['2026-01-01 00:00:00', BLUEBELL]);

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(BLUEBELL)).resolves.toEqual([]);
	});

	it('leaves the toggles of other feature codes alone', async () => {
		await insertCatalogRow('product_relation', ACME);
		await insertToggle(ACME, ORDER_FEATURE, false);

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(ACME, ORDER_FEATURE)).resolves.toEqual([
			{ tenantId: ACME, organizationId: null, featureId: ORDER_FEATURE, isEnabled: 0, deletedAt: null }
		]);
	});

	it('keeps a toggle that is already on as the only one', async () => {
		await insertCatalogRow('tag_product_variant', ACME);
		await insertToggle(ACME, CATALOG_FEATURE, true);

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(ACME)).resolves.toEqual([
			{ tenantId: ACME, organizationId: null, featureId: CATALOG_FEATURE, isEnabled: 1, deletedAt: null }
		]);
	});

	it('changes nothing when it runs again', async () => {
		await insertCatalogRow('product_variant_media', ACME);
		await insertCatalogRow('collection', GLOBEX);
		await insertToggle(ACME, CATALOG_FEATURE, false, { organizationId: ACME_STORE });
		await run('up', new EnableCatalogForActiveTenants1791000022140());
		const afterFirstRun = await allToggles();

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(allToggles()).resolves.toEqual(afterFirstRun);
	});

	it('keeps the toggles on when it is reverted', async () => {
		await insertCatalogRow('collection', GLOBEX);
		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await run('down', new EnableCatalogForActiveTenants1791000022140());

		await expect(togglesOf(GLOBEX)).resolves.toHaveLength(1);
	});

	it('writes nothing on an installation without a FEATURE_CATALOG row', async () => {
		await dataSource.query(`DELETE FROM "feature" WHERE "id" = ?`, [CATALOG_FEATURE]);
		await insertCatalogRow('collection', GLOBEX);

		await run('up', new EnableCatalogForActiveTenants1791000022140());

		await expect(allToggles()).resolves.toEqual([]);
	});

	it('runs on a database without the feature tables', async () => {
		await dataSource.query(`DROP TABLE "feature_organization"`);
		await dataSource.query(`DROP TABLE "feature"`);

		await expect(run('up', new EnableCatalogForActiveTenants1791000022140())).resolves.toBeUndefined();
	});
});
