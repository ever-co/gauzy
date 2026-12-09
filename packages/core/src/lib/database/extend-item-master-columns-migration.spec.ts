import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { tenantOrganizationBaseColumns } from './migration-helpers';
import { ExtendItemMasterColumns1791000022900 } from './migrations/1791000022900-ExtendItemMasterColumns';

const BASE = tenantOrganizationBaseColumns('sqlite');

/** The core item tables as they are before the migration, cut to the columns this spec reads. */
const FIXTURE_TABLES = [
	'CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)',
	'CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)',
	`CREATE TABLE "product" (${BASE}, "code" varchar NOT NULL, "enabled" boolean NOT NULL DEFAULT (1))`,
	`CREATE TABLE "product_variant" (${BASE}, "productId" varchar, "barcode" varchar(64))`,
	`CREATE TABLE "product_variant_setting" (${BASE}, "trackInventory" boolean NOT NULL DEFAULT (0), "productVariantId" varchar)`,
	`CREATE TABLE "product_option_group" (${BASE}, "name" varchar NOT NULL, "productId" varchar)`,
	`CREATE TABLE "product_option" (${BASE}, "name" varchar NOT NULL, "groupId" varchar)`,
	`CREATE TABLE "unit" (${BASE}, "categoryId" varchar NOT NULL, "code" varchar(32) NOT NULL, "name" varchar(64) NOT NULL, "factor" numeric(24,12) NOT NULL DEFAULT (1))`
];

const FIXTURE_ROWS = [
	`INSERT INTO "tenant" VALUES ('acme')`,
	`INSERT INTO "organization" VALUES ('acme-west')`,
	`INSERT INTO "product" ("id", "tenantId", "organizationId", "code") VALUES ('beans', 'acme', 'acme-west', 'ESP-1KG'), ('tea', 'acme', 'acme-west', 'TEA-100G')`,
	`INSERT INTO "product_variant" ("id", "tenantId", "organizationId", "productId", "barcode") VALUES ('beans-1kg', 'acme', 'acme-west', 'beans', '4006381333931')`,
	`INSERT INTO "product_variant_setting" ("id", "tenantId", "organizationId", "trackInventory", "productVariantId") VALUES ('beans-1kg-setting', 'acme', 'acme-west', 1, 'beans-1kg')`,
	`INSERT INTO "product_option_group" ("id", "tenantId", "organizationId", "name", "productId") VALUES ('size', 'acme', 'acme-west', 'Size', 'beans')`,
	`INSERT INTO "product_option" ("id", "tenantId", "organizationId", "name", "groupId") VALUES ('size-1kg', 'acme', 'acme-west', '1 kg', 'size')`,
	`INSERT INTO "unit" ("id", "tenantId", "organizationId", "categoryId", "code", "name") VALUES ('piece', 'acme', 'acme-west', 'count', 'PIECE', 'Piece'), ('case', 'acme', 'acme-west', 'count', 'CASE', 'Case')`
];

const NULLABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
	product: [
		'brandId',
		'endOfLifeAt',
		'warrantyDays',
		'shelfLifeDays',
		'minOrderQuantity',
		'orderMultiple',
		'leadTimeDays',
		'leadTimeBufferDays',
		'maxDiscountPercent',
		'overDeliveryAllowancePercent',
		'overBillingAllowancePercent',
		'deferredRevenueMonths',
		'deferredExpenseMonths',
		'withholdingCategoryId',
		'variantBasis',
		'normalizedName',
		'plainSummary'
	],
	product_variant: ['localFields'],
	product_option_group: ['attributeId'],
	product_option: ['attributeValueId'],
	unit: ['commonCode']
};

const FALSE_FLAGS: Readonly<Record<string, readonly string[]>> = {
	product: ['hasVariants'],
	product_variant_setting: [
		'isService',
		'isFixedAsset',
		'isCustomerProvided',
		'isSubcontracted',
		'usedInManufacturing',
		'isDropShip',
		'allowsAlternatives',
		'isCommissionEligible',
		'isBundle',
		'isKit',
		'priceOnList'
	]
};

interface ITableColumn {
	name: string;
	type: string;
	notnull: number;
	dflt_value: string | null;
}

function conversionRow(id: string, scope: string, factor: string, deletedAt = 'NULL'): string {
	return `INSERT INTO "unit_conversion" ("id", "tenantId", "organizationId", "productId", "unitId", "factor", "scopeKey", "deletedAt") VALUES ('${id}', 'acme', 'acme-west', 'beans', 'case', ${factor}, '${scope}', ${deletedAt})`;
}

describe('ExtendItemMasterColumns1791000022900 on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-item-master-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = ON');
		for (const ddl of FIXTURE_TABLES) {
			await dataSource.query(ddl);
		}
		for (const row of FIXTURE_ROWS) {
			await dataSource.query(row);
		}
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	const run = async (direction: 'up' | 'down', spy?: (queryRunner: QueryRunner) => void) => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			spy?.(queryRunner);
			await new ExtendItemMasterColumns1791000022900()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const columnsOf = async (table: string): Promise<ITableColumn[]> =>
		dataSource.query(`PRAGMA table_info("${table}")`);

	const indexNames = async (table: string): Promise<string[]> =>
		(await dataSource.query(`PRAGMA index_list("${table}")`)).map((index: { name: string }) => index.name);

	it('adds every new column as nullable without a default, or as a mark defaulted to false', async () => {
		await run('up');

		for (const [table, names] of Object.entries(NULLABLE_COLUMNS)) {
			const added = (await columnsOf(table)).filter((it) => names.includes(it.name));
			expect(added.map((it) => it.name).sort()).toEqual([...names].sort());
			for (const it of added) {
				expect({ table, name: it.name, notnull: it.notnull, dflt_value: it.dflt_value }).toEqual({
					table,
					name: it.name,
					notnull: 0,
					dflt_value: null
				});
			}
		}
		for (const [table, names] of Object.entries(FALSE_FLAGS)) {
			const added = (await columnsOf(table)).filter((it) => names.includes(it.name));
			expect(added.map((it) => it.name).sort()).toEqual([...names].sort());
			for (const it of added) {
				expect({ table, name: it.name, notnull: it.notnull, dflt_value: it.dflt_value }).toEqual({
					table,
					name: it.name,
					notnull: 1,
					dflt_value: '0'
				});
			}
		}
	});

	it('leaves every existing row and value as it was, with the new fields empty or false', async () => {
		await run('up');

		expect(
			await dataSource.query(
				`SELECT "id", "code", "enabled", "hasVariants", "brandId", "normalizedName" FROM "product" ORDER BY "id"`
			)
		).toEqual([
			{ id: 'beans', code: 'ESP-1KG', enabled: 1, hasVariants: 0, brandId: null, normalizedName: null },
			{ id: 'tea', code: 'TEA-100G', enabled: 1, hasVariants: 0, brandId: null, normalizedName: null }
		]);
		expect(
			await dataSource.query(
				`SELECT "trackInventory", "isService", "isKit", "priceOnList" FROM "product_variant_setting"`
			)
		).toEqual([{ trackInventory: 1, isService: 0, isKit: 0, priceOnList: 0 }]);
		expect(await dataSource.query(`SELECT "barcode", "localFields" FROM "product_variant"`)).toEqual([
			{ barcode: '4006381333931', localFields: null }
		]);
		expect(await dataSource.query(`SELECT "name", "attributeId" FROM "product_option_group"`)).toEqual([
			{ name: 'Size', attributeId: null }
		]);
		expect(await dataSource.query(`SELECT "name", "attributeValueId" FROM "product_option"`)).toEqual([
			{ name: '1 kg', attributeValueId: null }
		]);
		expect(await dataSource.query(`SELECT "code", "isActive", "commonCode" FROM "unit" ORDER BY "code"`)).toEqual([
			{ code: 'CASE', isActive: 1, commonCode: null },
			{ code: 'PIECE', isActive: 1, commonCode: null }
		]);
	});

	it('indexes the normalized name and the brand of live items', async () => {
		await run('up');

		expect(await indexNames('product')).toEqual(
			expect.arrayContaining(['IDX_product_org_normalized_name', 'IDX_product_org_brand'])
		);
	});

	it('creates unit_conversion with its indexes and one live conversion per unit and scope', async () => {
		await run('up');

		expect(await indexNames('unit_conversion')).toEqual(
			expect.arrayContaining([
				'IDX_unit_conversion_tenant',
				'IDX_unit_conversion_organization',
				'IDX_unit_conversion_is_active',
				'IDX_unit_conversion_is_archived',
				'IDX_unit_conversion_product',
				'IDX_unit_conversion_variant',
				'IDX_unit_conversion_unit',
				'UQ_unit_conversion_scope_unit'
			])
		);
		await dataSource.query(conversionRow('case-of-12', 'product:beans', '12'));
		await expect(dataSource.query(conversionRow('case-of-10', 'product:beans', '10'))).rejects.toThrow(/UNIQUE/);
		await dataSource.query(`UPDATE "unit_conversion" SET "deletedAt" = datetime('now') WHERE "id" = 'case-of-12'`);
		await expect(dataSource.query(conversionRow('case-of-10', 'product:beans', '10'))).resolves.toBeDefined();
		await expect(dataSource.query(conversionRow('case-org', '*', '6'))).resolves.toBeDefined();
	});

	it('refuses a factor of zero or below', async () => {
		await run('up');

		await expect(dataSource.query(conversionRow('empty-case', 'product:beans', '0'))).rejects.toThrow(/CHECK/);
		await expect(dataSource.query(conversionRow('negative-case', 'product:beans', '-12'))).rejects.toThrow(/CHECK/);
	});

	it('removes the conversions of an item that is deleted, and keeps the others', async () => {
		await run('up');
		await dataSource.query(conversionRow('case-of-12', 'product:beans', '12'));
		await dataSource.query(
			`INSERT INTO "unit_conversion" ("id", "tenantId", "organizationId", "unitId", "factor", "scopeKey") VALUES ('org-case', 'acme', 'acme-west', 'case', 6, '*')`
		);

		await dataSource.query(`DELETE FROM "product_variant" WHERE "productId" = 'beans'`);
		await dataSource.query(`DELETE FROM "product" WHERE "id" = 'beans'`);

		expect(await dataSource.query(`SELECT "id" FROM "unit_conversion"`)).toEqual([{ id: 'org-case' }]);
	});

	it('is a no-op the second time: up again issues no DDL and changes nothing', async () => {
		await run('up');
		const before = await dataSource.query(`SELECT "name", "sql" FROM "sqlite_master" ORDER BY "name"`);
		const statements: string[] = [];

		await run('up', (queryRunner) => {
			const query = queryRunner.query.bind(queryRunner);
			jest.spyOn(queryRunner, 'query').mockImplementation(async (sql: string, parameters?: unknown[]) => {
				statements.push(sql);
				return query(sql, parameters);
			});
		});

		expect(statements.filter((sql) => /^\s*(CREATE|ALTER|DROP)/i.test(sql))).toEqual([]);
		expect(await dataSource.query(`SELECT "name", "sql" FROM "sqlite_master" ORDER BY "name"`)).toEqual(before);
		expect(await dataSource.query(`SELECT COUNT(*) AS "count" FROM "product"`)).toEqual([{ count: 2 }]);
	});

	it('drops the table on down and keeps the additive columns, then runs up again', async () => {
		await run('up');
		await run('down');

		expect(await dataSource.query(`SELECT name FROM sqlite_master WHERE name = 'unit_conversion'`)).toEqual([]);
		expect((await columnsOf('product')).map((it) => it.name)).toEqual(expect.arrayContaining(['hasVariants']));

		await expect(run('up')).resolves.toBeUndefined();
		expect(await dataSource.query(`SELECT name FROM sqlite_master WHERE name = 'unit_conversion'`)).toEqual([
			{ name: 'unit_conversion' }
		]);
	});
});

/**
 * A runner for a database this machine has no server for: it records each statement, finds the core tables but no
 * column, index or constraint, and finds `unit_conversion` once the migration created it.
 */
function recordingRunner(type: string): { queryRunner: QueryRunner; statements: string[] } {
	const statements: string[] = [];
	const createsConversionTable = (sql: string) => /^CREATE TABLE IF NOT EXISTS .unit_conversion./.test(sql);
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		hasTable: async (table: string) => table !== 'unit_conversion' || statements.some(createsConversionTable),
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('ExtendItemMasterColumns1791000022900 on PostgreSQL and MySQL', () => {
	it('takes the core lock, then adds the columns, the partial indexes and the table on PostgreSQL', async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await new ExtendItemMasterColumns1791000022900().up(queryRunner);

		expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
		expect(statements).toContain('ALTER TABLE "product" ADD COLUMN "hasVariants" boolean NOT NULL DEFAULT false');
		expect(statements).toContain('ALTER TABLE "product" ADD COLUMN "minOrderQuantity" numeric(20,6)');
		expect(statements).toContain('ALTER TABLE "product_variant" ADD COLUMN "localFields" text');
		expect(statements).toContain('ALTER TABLE "unit" ADD COLUMN "commonCode" character varying(8)');
		expect(statements).toContain(
			'CREATE INDEX "IDX_product_org_normalized_name" ON "product" ("organizationId", "normalizedName") WHERE "deletedAt" IS NULL'
		);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX "UQ_unit_conversion_scope_unit" ON "unit_conversion" ("organizationId", "scopeKey", "unitId") WHERE "deletedAt" IS NULL'
		);
		expect(statements.find((sql) => sql.startsWith('CREATE TABLE'))).toContain(
			'CONSTRAINT "CHK_unit_conversion_factor_positive" CHECK ("factor" > 0)'
		);
		expect(statements).toContain(
			'ALTER TABLE "unit_conversion" ADD CONSTRAINT "FK_unit_conversion_unit" FOREIGN KEY ("unitId") REFERENCES "unit"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
		);
	});

	it('keeps one live conversion per unit and scope on MySQL through the deleted key', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new ExtendItemMasterColumns1791000022900().up(queryRunner);

		const createTable = statements.find((sql) => sql.startsWith('CREATE TABLE'));
		expect(createTable).toContain(
			"`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED"
		);
		expect(createTable).toMatch(/ENGINE=InnoDB$/);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `UQ_unit_conversion_scope_unit` ON `unit_conversion` (`organizationId`, `scopeKey`, `unitId`, `deletedKey`)'
		);
		expect(statements).toContain(
			'ALTER TABLE `product_variant_setting` ADD COLUMN `isKit` tinyint NOT NULL DEFAULT 0'
		);
	});

	it('drops the table, the indexes and the columns on down', async () => {
		const queries: string[] = [];
		const queryRunner = {
			connection: { options: { type: 'postgres' } },
			query: async (sql: string) => {
				queries.push(sql);
				return [{ present: 1 }];
			}
		} as unknown as QueryRunner;

		await new ExtendItemMasterColumns1791000022900().down(queryRunner);

		const ddl = queries.filter((sql) => /^(DROP|ALTER)/.test(sql));
		expect(ddl.slice(0, 3)).toEqual([
			'DROP TABLE IF EXISTS "unit_conversion"',
			'DROP INDEX "IDX_product_org_normalized_name"',
			'DROP INDEX "IDX_product_org_brand"'
		]);
		expect(ddl).toContain('ALTER TABLE "product" DROP COLUMN "brandId"');
		expect(ddl).toContain('ALTER TABLE "product_variant_setting" DROP COLUMN "priceOnList"');
		expect(ddl).toHaveLength(3 + 33);
	});

	it('refuses a database it was not written for before running anything', async () => {
		const { queryRunner, statements } = recordingRunner('mssql');

		await expect(new ExtendItemMasterColumns1791000022900().up(queryRunner)).rejects.toThrow(
			'Unsupported database'
		);
		expect(statements).toEqual([]);
	});
});
