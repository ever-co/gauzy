/**
 * The foreign keys of the core item columns that name catalogue rows, run on a real better-sqlite3 database with
 * its foreign keys enforced, and on runners that record what PostgreSQL and MySQL would be sent.
 *
 * `@gauzy/core` is replaced by its migration helpers module, which is what the migrations import from it: the
 * barrel boots the whole application. The kernel tables carry only the columns these cases read, the item master
 * columns of `ExtendItemMasterColumns1791000022900` included.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { DataSource, QueryRunner } from 'typeorm';
import { CreateItemMasterTables1791000022110 } from './migrations/1791000022110-CreateItemMasterTables';
import { AddItemMasterForeignKeys1791000022910 } from './migrations/1791000022910-AddItemMasterForeignKeys';

const TENANT = 'aa000000-0000-4000-8000-000000000001';
const ACME = 'bb000000-0000-4000-8000-000000000001';
const BRAND = 'cc000000-0000-4000-8000-000000000001';
const COLOR = 'cc000000-0000-4000-8000-000000000002';
const RED = 'cc000000-0000-4000-8000-000000000003';
const MISSING_ROW = 'cc000000-0000-4000-8000-00000000ffff';
const ESPRESSO = 'dd000000-0000-4000-8000-000000000001';
const FILTER_PAPERS = 'dd000000-0000-4000-8000-000000000002';
const MUG = 'dd000000-0000-4000-8000-000000000003';
const MUG_COLORS = 'ee000000-0000-4000-8000-000000000001';
const OLD_SIZES = 'ee000000-0000-4000-8000-000000000002';
const MUG_RED = 'ff000000-0000-4000-8000-000000000001';
const OLD_LARGE = 'ff000000-0000-4000-8000-000000000002';

const KERNEL_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "product" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar, "brandId" varchar)`,
	`CREATE TABLE "product_variant" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "product_option_group" ("id" varchar PRIMARY KEY NOT NULL, "attributeId" varchar)`,
	`CREATE TABLE "product_option" ("id" varchar PRIMARY KEY NOT NULL, "attributeValueId" varchar)`,
	`CREATE TABLE "unit" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "image_asset" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization_contact" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "contact_group" ("id" varchar PRIMARY KEY NOT NULL)`
];

describe('AddItemMasterForeignKeys1791000022910 (SQLite)', () => {
	let dataSource: DataSource;

	async function run(direction: 'up' | 'down'): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await new AddItemMasterForeignKeys1791000022910()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	}

	async function schema(): Promise<unknown[]> {
		return dataSource.query(`SELECT "type", "name", "sql" FROM sqlite_master ORDER BY "type", "name"`);
	}

	async function coreItemRows(): Promise<unknown[][]> {
		return Promise.all([
			dataSource.query(`SELECT * FROM "product" ORDER BY "id"`),
			dataSource.query(`SELECT * FROM "product_option_group" ORDER BY "id"`),
			dataSource.query(`SELECT * FROM "product_option" ORDER BY "id"`)
		]);
	}

	async function brandOf(productId: string): Promise<string | null> {
		const [row] = await dataSource.query(`SELECT "brandId" FROM "product" WHERE "id" = ?`, [productId]);
		return row.brandId;
	}

	async function attributeOf(groupId: string): Promise<string | null> {
		const [row] = await dataSource.query(`SELECT "attributeId" FROM "product_option_group" WHERE "id" = ?`, [
			groupId
		]);
		return row.attributeId;
	}

	async function attributeValueOf(optionId: string): Promise<string | null> {
		const [row] = await dataSource.query(`SELECT "attributeValueId" FROM "product_option" WHERE "id" = ?`, [
			optionId
		]);
		return row.attributeValueId;
	}

	async function insertCatalogueRows(): Promise<void> {
		await dataSource.query(
			`INSERT INTO "brand" ("id", "tenantId", "organizationId", "code", "name") VALUES (?, ?, ?, 'ACME', 'Acme Roasters')`,
			[BRAND, TENANT, ACME]
		);
		await dataSource.query(
			`INSERT INTO "item_attribute" ("id", "tenantId", "organizationId", "code", "name", "kind") VALUES (?, ?, ?, 'COLOR', 'Color', 'LIST')`,
			[COLOR, TENANT, ACME]
		);
		await dataSource.query(
			`INSERT INTO "item_attribute_value" ("id", "tenantId", "organizationId", "attributeId", "value") VALUES (?, ?, ?, ?, 'Red')`,
			[RED, TENANT, ACME, COLOR]
		);
	}

	async function insertCoreItems(): Promise<void> {
		await dataSource.query(
			`INSERT INTO "product" ("id", "name", "brandId") VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)`,
			[ESPRESSO, 'Espresso beans', BRAND, FILTER_PAPERS, 'Filter papers', MISSING_ROW, MUG, 'Mug', null]
		);
		await dataSource.query(`INSERT INTO "product_option_group" ("id", "attributeId") VALUES (?, ?), (?, ?)`, [
			MUG_COLORS,
			COLOR,
			OLD_SIZES,
			MISSING_ROW
		]);
		await dataSource.query(`INSERT INTO "product_option" ("id", "attributeValueId") VALUES (?, ?), (?, ?)`, [
			MUG_RED,
			RED,
			OLD_LARGE,
			MISSING_ROW
		]);
	}

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', logging: false });
		await dataSource.initialize();
		await dataSource.query(`PRAGMA foreign_keys = ON`);
		for (const ddl of KERNEL_TABLES) {
			await dataSource.query(ddl);
		}
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT]);
		await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [ACME]);
		const queryRunner = dataSource.createQueryRunner();
		await new CreateItemMasterTables1791000022110().up(queryRunner);
		await queryRunner.release();
		await insertCatalogueRows();
		await insertCoreItems();
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	it('sets to null an id that names no catalogue row, and keeps the ones that do', async () => {
		await run('up');

		await expect(brandOf(ESPRESSO)).resolves.toBe(BRAND);
		await expect(brandOf(FILTER_PAPERS)).resolves.toBeNull();
		await expect(brandOf(MUG)).resolves.toBeNull();
		await expect(attributeOf(MUG_COLORS)).resolves.toBe(COLOR);
		await expect(attributeOf(OLD_SIZES)).resolves.toBeNull();
		await expect(attributeValueOf(MUG_RED)).resolves.toBe(RED);
		await expect(attributeValueOf(OLD_LARGE)).resolves.toBeNull();
	});

	it('adds no key, trigger or index on SQLite, which cannot add a key to an existing table', async () => {
		const before = await schema();

		await run('up');

		await expect(schema()).resolves.toEqual(before);
	});

	it('issues no DDL and changes no row when it runs again', async () => {
		await run('up');
		const schemaBefore = await schema();
		const rowsBefore = await coreItemRows();
		const queryRunner = dataSource.createQueryRunner();
		const query = jest.spyOn(queryRunner, 'query');

		await new AddItemMasterForeignKeys1791000022910().up(queryRunner);
		await queryRunner.release();

		const statements = query.mock.calls.map(([sql]) => sql);
		expect(statements.filter((sql) => /^(CREATE|ALTER|DROP|INSERT|DELETE)\b/.test(sql))).toEqual([]);
		await expect(schema()).resolves.toEqual(schemaBefore);
		await expect(coreItemRows()).resolves.toEqual(rowsBefore);
	});

	it('changes nothing on the way down on SQLite, which has no key to drop', async () => {
		await run('up');
		const schemaBefore = await schema();
		const rowsBefore = await coreItemRows();

		await run('down');

		await expect(schema()).resolves.toEqual(schemaBefore);
		await expect(coreItemRows()).resolves.toEqual(rowsBefore);
	});

	it('leaves a database whose items have no brand column as it is', async () => {
		await dataSource.query(`DROP TABLE "product"`);
		await dataSource.query(`CREATE TABLE "product" ("id" varchar PRIMARY KEY NOT NULL)`);

		await run('up');

		await expect(dataSource.query(`SELECT * FROM "product"`)).resolves.toEqual([]);
		await expect(attributeOf(OLD_SIZES)).resolves.toBeNull();
		await expect(attributeValueOf(OLD_LARGE)).resolves.toBeNull();
	});
});

interface IRecordedRunner {
	readonly queryRunner: QueryRunner;
	readonly statements: string[];
}

/**
 * A runner for a database this machine has no server for: it records each statement, finds every table and
 * column, finds the foreign keys only when `keysExist` says so, and reads no rows.
 */
function recordingRunner(type: string, keysExist = false): IRecordedRunner {
	const statements: string[] = [];
	const answer = (sql: string): unknown[] => {
		const probesColumn = /information_schema\.columns/i.test(sql);
		if (probesColumn) {
			return [{ present: 1 }];
		}
		const probesConstraint = sql.includes('pg_constraint') || sql.includes('TABLE_CONSTRAINTS');
		if (probesConstraint && keysExist) {
			return [{ present: 1 }];
		}
		return [];
	};
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => true,
		query: async (sql: string) => {
			statements.push(sql);
			return answer(sql);
		}
	} as unknown as QueryRunner;

	return { queryRunner, statements };
}

describe('AddItemMasterForeignKeys1791000022910 on PostgreSQL and MySQL', () => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	async function upStatements(type: string, keysExist = false): Promise<string[]> {
		const { queryRunner, statements } = recordingRunner(type, keysExist);
		await new AddItemMasterForeignKeys1791000022910().up(queryRunner);
		return statements;
	}

	async function downStatements(type: string, keysExist: boolean): Promise<string[]> {
		const { queryRunner, statements } = recordingRunner(type, keysExist);
		await new AddItemMasterForeignKeys1791000022910().down(queryRunner);
		return statements;
	}

	function writes(statements: string[]): string[] {
		return statements.filter((sql) => /^(UPDATE|ALTER)\b/.test(sql));
	}

	it('clears the ids that name no row before it adds each key on PostgreSQL, under the catalogue lock', async () => {
		const statements = await upStatements('postgres');

		expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
		expect(writes(statements)).toEqual([
			'UPDATE "product" SET "brandId" = NULL WHERE "product"."brandId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "brand" WHERE "brand"."id" = "product"."brandId")',
			'ALTER TABLE "product" ADD CONSTRAINT "FK_product_brand" FOREIGN KEY ("brandId") REFERENCES "brand"("id") ON DELETE SET NULL ON UPDATE NO ACTION',
			'UPDATE "product_option_group" SET "attributeId" = NULL WHERE "product_option_group"."attributeId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "item_attribute" WHERE "item_attribute"."id" = "product_option_group"."attributeId")',
			'ALTER TABLE "product_option_group" ADD CONSTRAINT "FK_product_option_group_attribute" FOREIGN KEY ("attributeId") REFERENCES "item_attribute"("id") ON DELETE SET NULL ON UPDATE NO ACTION',
			'UPDATE "product_option" SET "attributeValueId" = NULL WHERE "product_option"."attributeValueId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "item_attribute_value" WHERE "item_attribute_value"."id" = "product_option"."attributeValueId")',
			'ALTER TABLE "product_option" ADD CONSTRAINT "FK_product_option_attribute_value" FOREIGN KEY ("attributeValueId") REFERENCES "item_attribute_value"("id") ON DELETE SET NULL ON UPDATE NO ACTION'
		]);
	});

	it('adds the same keys on MySQL, each after its ids are cleared', async () => {
		const statements = await upStatements('mysql');

		expect(writes(statements)).toEqual([
			'UPDATE `product` SET `brandId` = NULL WHERE `product`.`brandId` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `brand` WHERE `brand`.`id` = `product`.`brandId`)',
			'ALTER TABLE `product` ADD CONSTRAINT `FK_product_brand` FOREIGN KEY (`brandId`) REFERENCES `brand`(`id`) ON DELETE SET NULL ON UPDATE NO ACTION',
			'UPDATE `product_option_group` SET `attributeId` = NULL WHERE `product_option_group`.`attributeId` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `item_attribute` WHERE `item_attribute`.`id` = `product_option_group`.`attributeId`)',
			'ALTER TABLE `product_option_group` ADD CONSTRAINT `FK_product_option_group_attribute` FOREIGN KEY (`attributeId`) REFERENCES `item_attribute`(`id`) ON DELETE SET NULL ON UPDATE NO ACTION',
			'UPDATE `product_option` SET `attributeValueId` = NULL WHERE `product_option`.`attributeValueId` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `item_attribute_value` WHERE `item_attribute_value`.`id` = `product_option`.`attributeValueId`)',
			'ALTER TABLE `product_option` ADD CONSTRAINT `FK_product_option_attribute_value` FOREIGN KEY (`attributeValueId`) REFERENCES `item_attribute_value`(`id`) ON DELETE SET NULL ON UPDATE NO ACTION'
		]);
	});

	it('clears nothing and adds nothing once the keys exist', async () => {
		await expect(upStatements('postgres', true).then(writes)).resolves.toEqual([]);
		await expect(upStatements('mysql', true).then(writes)).resolves.toEqual([]);
	});

	it('drops only its keys on the way down', async () => {
		await expect(downStatements('postgres', true).then(writes)).resolves.toEqual([
			'ALTER TABLE "product_option" DROP CONSTRAINT "FK_product_option_attribute_value"',
			'ALTER TABLE "product_option_group" DROP CONSTRAINT "FK_product_option_group_attribute"',
			'ALTER TABLE "product" DROP CONSTRAINT "FK_product_brand"'
		]);
		await expect(downStatements('mysql', true).then(writes)).resolves.toEqual([
			'ALTER TABLE `product_option` DROP FOREIGN KEY `FK_product_option_attribute_value`',
			'ALTER TABLE `product_option_group` DROP FOREIGN KEY `FK_product_option_group_attribute`',
			'ALTER TABLE `product` DROP FOREIGN KEY `FK_product_brand`'
		]);
		await expect(downStatements('postgres', false).then(writes)).resolves.toEqual([]);
	});
});
