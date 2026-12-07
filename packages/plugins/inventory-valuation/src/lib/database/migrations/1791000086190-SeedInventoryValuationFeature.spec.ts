/**
 * `SeedInventoryValuationFeature1791000086190` on a real SQLite file database, and the statements it sends on
 * PostgreSQL and MySQL: an existing installation gets the catalogue row the fresh-install seed writes, every live
 * tenant without a tenant-wide toggle gets a disabled one, a second run writes nothing, and `down` changes nothing.
 */
// The core barrel boots the whole application graph; the migration calls only the migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { COMMERCE_CATALOGUE } from '@gauzy/core/src/lib/feature/commerce-feature-catalogue';
import { INVENTORY_VALUATION_FEATURE_ROW, INVENTORY_VALUATION_FEATURES } from '../../inventory-valuation.features';
import { INVENTORY_VALUATION_MIGRATION_LOCK } from '../migration-lock';
import { INVENTORY_VALUATION_MIGRATIONS } from './index';
import { SeedInventoryValuationFeature1791000086190 } from './1791000086190-SeedInventoryValuationFeature';

/** The MySQL lock of `gauzy_acme`, the database the recording runner answers. */
const MYSQL_LOCK = databaseScopedMysqlLockName(INVENTORY_VALUATION_MIGRATION_LOCK, 'gauzy_acme');

jest.setTimeout(60_000);

const CODE = 'FEATURE_INVENTORY_VALUATION';

const CREATE_TENANT_TABLE = `CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`;
const CREATE_FEATURE_TABLE = `CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "name" varchar NOT NULL, "code" varchar NOT NULL, "isPaid" boolean NOT NULL DEFAULT (0), "description" varchar, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, "parentId" varchar)`;
const CREATE_FEATURE_ORGANIZATION_TABLE = `CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1), "deletedAt" datetime)`;

type FeatureRow = {
	id: string;
	name: string;
	code: string;
	description: string;
	image: string | null;
	link: string;
	status: string;
	icon: string;
};

/**
 * A runner for a dialect this machine has no server for: it records each statement, obtains every named lock and
 * finds no row.
 */
function recordingRunner(type: string): { queryRunner: QueryRunner; statements: unknown[][] } {
	const statements: unknown[][] = [];
	const queryRunner = {
		connection: { options: { type } },
		query: async (sql: string, parameters?: unknown[]) => {
			statements.push([sql, parameters]);
			if (sql.startsWith('SELECT DATABASE()')) {
				return [{ database: 'gauzy_acme' }];
			}
			if (sql.startsWith('SELECT GET_LOCK')) {
				return [{ acquired: 1 }];
			}
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('SeedInventoryValuationFeature1791000086190', () => {
	let dir: string;
	let dataSource: DataSource;

	const featureRows = async (): Promise<FeatureRow[]> =>
		dataSource.query(
			`SELECT "id", "name", "code", "description", "image", "link", "status", "icon" FROM "feature" WHERE "code" = ?`,
			[CODE]
		);
	/** A catalogue row an earlier seed wrote, with a description of its own so a rewrite would show. */
	const addFeatureRow = async (): Promise<string> => {
		const id = randomUUID();
		await dataSource.query(
			`INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				id,
				'Stock valuation',
				CODE,
				'Kept as it was',
				null,
				'pages/inventory/valuation',
				'info',
				'pricetags-outline'
			]
		);
		return id;
	};
	const addTenant = async (deletedAt: string | null = null): Promise<string> => {
		const id = randomUUID();
		await dataSource.query(`INSERT INTO "tenant" ("id", "deletedAt") VALUES (?, ?)`, [id, deletedAt]);
		return id;
	};
	const addToggle = async (toggle: {
		tenantId: string;
		featureId: string;
		organizationId?: string;
		isEnabled: number;
		deletedAt?: string;
	}): Promise<void> => {
		await dataSource.query(
			`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES (?, ?, ?, ?, ?, ?)`,
			[
				randomUUID(),
				toggle.tenantId,
				toggle.organizationId ?? null,
				toggle.featureId,
				toggle.isEnabled,
				toggle.deletedAt ?? null
			]
		);
	};
	/** A tenant's live tenant-wide toggles of the feature, as `isEnabled` values. */
	const tenantWideToggles = async (tenantId: string): Promise<number[]> => {
		const rows: Array<{ isEnabled: number }> = await dataSource.query(
			`SELECT "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" "f" ON "f"."id" = "fo"."featureId"
			 WHERE "f"."code" = ? AND "fo"."tenantId" = ? AND "fo"."organizationId" IS NULL AND "fo"."deletedAt" IS NULL`,
			[CODE, tenantId]
		);
		return rows.map((row) => row.isEnabled);
	};
	const allToggles = async (): Promise<unknown[]> =>
		dataSource.query(`SELECT * FROM "feature_organization" ORDER BY "id"`);
	const run = async (step: 'up' | 'down') => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await new SeedInventoryValuationFeature1791000086190()[step](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'seed-inventory-valuation-feature-'));
	});

	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: join(dir, `${randomUUID()}.sqlite3`),
			logging: false
		});
		await dataSource.initialize();
		await dataSource.query(CREATE_TENANT_TABLE);
		await dataSource.query(CREATE_FEATURE_TABLE);
		await dataSource.query(CREATE_FEATURE_ORGANIZATION_TABLE);
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	it('writes the row the core catalogue gives a fresh installation, and the one the plugin contributes', () => {
		const catalogued = COMMERCE_CATALOGUE.find((entry) => entry.code === CODE);
		const contributed = INVENTORY_VALUATION_FEATURES.find((entry) => entry.code === CODE);

		expect(catalogued).toEqual({ ...INVENTORY_VALUATION_FEATURE_ROW, defaultEnabled: false });
		expect(contributed).toEqual(
			expect.objectContaining({
				name: INVENTORY_VALUATION_FEATURE_ROW.name,
				description: INVENTORY_VALUATION_FEATURE_ROW.description,
				icon: INVENTORY_VALUATION_FEATURE_ROW.icon,
				link: INVENTORY_VALUATION_FEATURE_ROW.link,
				defaultEnabled: false
			})
		);
	});

	it('is in the plugin set, inside the plugin range and after the core feature seed', () => {
		expect(INVENTORY_VALUATION_MIGRATIONS).toContain(SeedInventoryValuationFeature1791000086190);
		expect(new SeedInventoryValuationFeature1791000086190().name).toBe(
			SeedInventoryValuationFeature1791000086190.name
		);
		const timestamp = Number(/(\d{13})$/.exec(SeedInventoryValuationFeature1791000086190.name)?.[1]);
		expect(timestamp).toBeGreaterThanOrEqual(1791000086100);
		expect(timestamp).toBeLessThanOrEqual(1791000086199);
		expect(timestamp).toBeGreaterThan(1791000000510);
	});

	it('gives an installation without the row the catalogue row, and no toggle while it has no tenant', async () => {
		await run('up');

		const rows = await featureRows();
		expect(rows).toHaveLength(1);
		const { id, ...row } = rows[0];
		expect(id).toMatch(/^[0-9a-f-]{36}$/);
		expect(row).toEqual(INVENTORY_VALUATION_FEATURE_ROW);
		expect(await allToggles()).toEqual([]);
	});

	it('gives every live tenant without a tenant-wide toggle a disabled one, so Settings shows the feature off as the server reads it', async () => {
		const featureId = await addFeatureRow();
		const plain = await addTenant();
		const withOrganizationToggleOnly = await addTenant();
		const deleted = await addTenant('2026-11-01 00:00:00');
		await addToggle({
			tenantId: withOrganizationToggleOnly,
			organizationId: randomUUID(),
			featureId,
			isEnabled: 1
		});

		await run('up');

		expect(await tenantWideToggles(plain)).toEqual([0]);
		expect(await tenantWideToggles(withOrganizationToggleOnly)).toEqual([0]);
		expect(await tenantWideToggles(deleted)).toEqual([]);
	});

	it('keeps the tenant-wide toggle a tenant already has, and adds none beside it', async () => {
		const featureId = await addFeatureRow();
		const switchedOn = await addTenant();
		const softDeletedToggle = await addTenant();
		await addToggle({ tenantId: switchedOn, featureId, isEnabled: 1 });
		await addToggle({ tenantId: softDeletedToggle, featureId, isEnabled: 1, deletedAt: '2026-11-01 00:00:00' });

		await run('up');

		expect(await tenantWideToggles(switchedOn)).toEqual([1]);
		expect(await tenantWideToggles(softDeletedToggle)).toEqual([0]);
	});

	it('writes nothing the second time', async () => {
		const tenantId = await addTenant();
		await run('up');
		const rows = await featureRows();
		const toggles = await allToggles();

		await run('up');

		expect(await featureRows()).toEqual(rows);
		expect(await allToggles()).toEqual(toggles);
		expect(await tenantWideToggles(tenantId)).toEqual([0]);
	});

	it('leaves the row a fresh installation already has as it is', async () => {
		const id = await addFeatureRow();

		await run('up');

		const rows = await featureRows();
		expect(rows.map((row) => [row.id, row.description])).toEqual([[id, 'Kept as it was']]);
	});

	it('changes nothing on down after a fresh install, where the core seed wrote the row and tenants set their toggles', async () => {
		const featureId = await addFeatureRow();
		const switchedOn = await addTenant();
		await addToggle({ tenantId: switchedOn, featureId, isEnabled: 1 });
		await addToggle({ tenantId: switchedOn, organizationId: randomUUID(), featureId, isEnabled: 0 });
		await run('up');
		const rows = await featureRows();
		const toggles = await allToggles();

		await run('down');

		expect(await featureRows()).toEqual(rows);
		expect(await allToggles()).toEqual(toggles);
		expect(toggles).toHaveLength(2);
	});

	it('changes nothing on down after the rows it wrote itself either, since they look the same', async () => {
		const tenantId = await addTenant();
		await run('up');

		await run('down');

		expect(await featureRows()).toHaveLength(1);
		expect(await tenantWideToggles(tenantId)).toEqual([0]);
	});

	it('takes the lock of the set first on PostgreSQL, and writes the statements of the dialect', async () => {
		const postgres = recordingRunner('postgres');

		await new SeedInventoryValuationFeature1791000086190().up(postgres.queryRunner);

		expect(postgres.statements[0]).toEqual([
			'SELECT pg_advisory_xact_lock(hashtext($1))',
			[INVENTORY_VALUATION_MIGRATION_LOCK]
		]);
		expect(postgres.statements[1]).toEqual(['SELECT "id" FROM "feature" WHERE "code" = $1', [CODE]]);
		expect(postgres.statements[2][0]).toBe(
			'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
		);
		expect(postgres.statements.map(([sql]) => String(sql)).some((sql) => sql.includes('GET_LOCK'))).toBe(false);
	});

	it('checks and writes on MySQL under one named lock, so two instances upgrading one database write one row', async () => {
		const mysql = recordingRunner('mysql');

		await new SeedInventoryValuationFeature1791000086190().up(mysql.queryRunner);

		const statements = mysql.statements.map(([sql]) => String(sql));
		expect(mysql.statements[0]).toEqual(['SELECT DATABASE() AS `database`', undefined]);
		expect(mysql.statements[1]).toEqual(['SELECT GET_LOCK(?, 120) AS `acquired`', [MYSQL_LOCK]]);
		expect(mysql.statements[mysql.statements.length - 1]).toEqual(['SELECT RELEASE_LOCK(?)', [MYSQL_LOCK]]);
		const probe = statements.indexOf('SELECT `id` FROM `feature` WHERE `code` = ?');
		const insert = statements.findIndex((sql) => sql.startsWith('INSERT INTO `feature`'));
		const tenants = statements.findIndex((sql) => sql.startsWith('SELECT `t`.`id` AS `tenantId`'));
		expect(probe).toBeGreaterThan(0);
		expect(insert).toBeGreaterThan(probe);
		expect(tenants).toBeGreaterThan(insert);
		expect(tenants).toBeLessThan(statements.length - 1);
	});

	it('releases the MySQL lock when the seed fails, and refuses to seed without the lock', async () => {
		const failing = recordingRunner('mysql');
		const query = failing.queryRunner.query.bind(failing.queryRunner);
		failing.queryRunner.query = (async (sql: string, parameters?: unknown[]) => {
			if (sql.startsWith('INSERT INTO `feature`')) {
				throw new Error('Deadlock found');
			}
			return query(sql, parameters);
		}) as QueryRunner['query'];
		const refused = recordingRunner('mysql');
		refused.queryRunner.query = (async (sql: string) => {
			refused.statements.push([sql]);
			return [{ acquired: 0 }];
		}) as QueryRunner['query'];

		await expect(new SeedInventoryValuationFeature1791000086190().up(failing.queryRunner)).rejects.toThrow(
			'Deadlock found'
		);
		await expect(new SeedInventoryValuationFeature1791000086190().up(refused.queryRunner)).rejects.toThrow(
			INVENTORY_VALUATION_MIGRATION_LOCK
		);

		expect(failing.statements[failing.statements.length - 1]).toEqual(['SELECT RELEASE_LOCK(?)', [MYSQL_LOCK]]);
		expect(refused.statements).toHaveLength(2);
	});
});
