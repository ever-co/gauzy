/**
 * The `FEATURE_ITEM_MASTER` catalogue row reaches an installation whose core feature seed has already run, run on a
 * real better-sqlite3 database.
 *
 * `@gauzy/core` is replaced by its migration helpers module, which is what the migration imports from it: the
 * barrel boots the whole application. The feature and toggle tables carry the columns of the platform's own SQLite
 * schema that the migration reads and writes.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { COMMERCE_CATALOGUE } from '@gauzy/core/src/lib/feature/commerce-feature-catalogue';
import {
	ITEM_MASTER_FEATURE_ROW,
	SeedItemMasterFeature1791000022150
} from './migrations/1791000022150-SeedItemMasterFeature';

const ROW_COLUMNS = '"name", "code", "description", "image", "link", "status", "icon"';
const ACME = 'bb000000-0000-4000-8000-000000000001';
const GLOBEX = 'bb000000-0000-4000-8000-000000000002';
const BLUEBELL = 'bb000000-0000-4000-8000-000000000003';
const ACME_STORE = 'cc000000-0000-4000-8000-000000000001';

interface IToggleRow {
	tenantId: string;
	organizationId: string | null;
	isEnabled: number;
}

describe('SeedItemMasterFeature1791000022150 (SQLite)', () => {
	let dataSource: DataSource;

	async function itemMasterId(): Promise<string> {
		const [{ id }] = await dataSource.query(`SELECT "id" FROM "feature" WHERE "code" = ?`, ['FEATURE_ITEM_MASTER']);
		return id;
	}

	async function insertToggle(tenantId: string, isEnabled: boolean, organizationId: string | null = null) {
		await dataSource.query(
			`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled") VALUES (?, ?, ?, ?, ?)`,
			[randomUUID(), tenantId, organizationId, await itemMasterId(), Number(isEnabled)]
		);
	}

	async function itemMasterToggles(): Promise<IToggleRow[]> {
		return dataSource.query(
			`SELECT "tenantId", "organizationId", "isEnabled" FROM "feature_organization" WHERE "featureId" = ? ORDER BY "tenantId", "organizationId"`,
			[await itemMasterId()]
		);
	}

	async function run(direction: 'up' | 'down'): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await new SeedItemMasterFeature1791000022150()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	}

	async function itemMasterRows(): Promise<unknown[]> {
		return dataSource.query(`SELECT ${ROW_COLUMNS} FROM "feature" WHERE "code" = ?`, ['FEATURE_ITEM_MASTER']);
	}

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', logging: false });
		await dataSource.initialize();
		await dataSource.query(
			`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "name" varchar NOT NULL, "code" varchar NOT NULL, "isPaid" boolean NOT NULL DEFAULT (0), "description" varchar, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, "parentId" varchar)`
		);
		await dataSource.query(
			`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "organizationId" varchar, "isEnabled" boolean NOT NULL DEFAULT (1), "featureId" varchar NOT NULL, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "deletedAt" datetime, "archivedAt" datetime)`
		);
		await dataSource.query(
			`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "deletedAt" datetime)`
		);
		await dataSource.query(
			`INSERT INTO "tenant" ("id", "name", "deletedAt") VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)`,
			[ACME, 'Acme', null, GLOBEX, 'Globex', null, BLUEBELL, 'Bluebell', '2026-01-01 00:00:00']
		);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	it('writes the row the fresh-install seed writes for the code', async () => {
		const entry = COMMERCE_CATALOGUE.find((item) => item.code === 'FEATURE_ITEM_MASTER');

		await run('up');

		expect(ITEM_MASTER_FEATURE_ROW).toEqual({
			name: entry?.name,
			code: entry?.code,
			description: entry?.description,
			image: entry?.image,
			link: entry?.link,
			status: entry?.status,
			icon: entry?.icon
		});
		await expect(itemMasterRows()).resolves.toEqual([ITEM_MASTER_FEATURE_ROW]);
	});

	it('gives every live tenant a tenant-wide toggle switched off, so Settings shows what the guard reads', async () => {
		await run('up');

		await expect(itemMasterToggles()).resolves.toEqual([
			{ tenantId: ACME, organizationId: null, isEnabled: 0 },
			{ tenantId: GLOBEX, organizationId: null, isEnabled: 0 }
		]);
	});

	it('leaves the tenant toggle a tenant already has as it is', async () => {
		await run('up');
		await dataSource.query(`DELETE FROM "feature_organization"`);
		await insertToggle(ACME, true);

		await run('up');

		await expect(itemMasterToggles()).resolves.toEqual([
			{ tenantId: ACME, organizationId: null, isEnabled: 1 },
			{ tenantId: GLOBEX, organizationId: null, isEnabled: 0 }
		]);
	});

	it('writes the tenant-wide toggle beside an organization toggle, which it leaves as it is', async () => {
		await run('up');
		await dataSource.query(`DELETE FROM "feature_organization"`);
		await insertToggle(ACME, true, ACME_STORE);

		await run('up');

		await expect(itemMasterToggles()).resolves.toEqual([
			{ tenantId: ACME, organizationId: null, isEnabled: 0 },
			{ tenantId: ACME, organizationId: ACME_STORE, isEnabled: 1 },
			{ tenantId: GLOBEX, organizationId: null, isEnabled: 0 }
		]);
	});

	it('keeps one row and one toggle per tenant when it runs twice', async () => {
		await run('up');
		await run('up');

		await expect(itemMasterRows()).resolves.toHaveLength(1);
		await expect(itemMasterToggles()).resolves.toHaveLength(2);
	});

	it('leaves the row an installation already has as it is', async () => {
		await dataSource.query(`INSERT INTO "feature" ("id", ${ROW_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
			randomUUID(),
			'Item master',
			'FEATURE_ITEM_MASTER',
			'Described by the administrator.',
			null,
			'settings/features',
			'info',
			'grid-outline'
		]);

		await run('up');

		await expect(itemMasterRows()).resolves.toEqual([
			{ ...ITEM_MASTER_FEATURE_ROW, description: 'Described by the administrator.' }
		]);
		await expect(itemMasterToggles()).resolves.toEqual([
			{ tenantId: ACME, organizationId: null, isEnabled: 0 },
			{ tenantId: GLOBEX, organizationId: null, isEnabled: 0 }
		]);
	});

	it('keeps the core seed row and every toggle when it is reverted on a fresh installation', async () => {
		await dataSource.query(`INSERT INTO "feature" ("id", ${ROW_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
			randomUUID(),
			...Object.values(ITEM_MASTER_FEATURE_ROW)
		]);
		await insertToggle(ACME, false);
		await insertToggle(GLOBEX, true);
		await insertToggle(ACME, true, ACME_STORE);
		await run('up');
		const togglesBefore = await itemMasterToggles();

		await run('down');

		await expect(itemMasterRows()).resolves.toEqual([ITEM_MASTER_FEATURE_ROW]);
		await expect(itemMasterToggles()).resolves.toEqual(togglesBefore);
		expect(togglesBefore).toHaveLength(3);
	});

	it('keeps the row and the toggles it wrote when it is reverted', async () => {
		await run('up');
		await insertToggle(ACME, true, ACME_STORE);

		await run('down');

		await expect(itemMasterRows()).resolves.toEqual([ITEM_MASTER_FEATURE_ROW]);
		await expect(itemMasterToggles()).resolves.toHaveLength(3);
	});

	it('runs both ways on a database without the feature tables', async () => {
		await dataSource.query(`DROP TABLE "feature_organization"`);
		await dataSource.query(`DROP TABLE "feature"`);

		await expect(run('up')).resolves.toBeUndefined();
		await expect(run('down')).resolves.toBeUndefined();
	});
});
