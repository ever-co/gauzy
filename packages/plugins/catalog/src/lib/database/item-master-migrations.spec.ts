/**
 * The item master migrations of the catalogue: the new tables, the alternative columns of `product_relation` and the
 * copy of each variant's legacy barcode, run on a real better-sqlite3 database with its foreign keys enforced, and on
 * runners that record what PostgreSQL and MySQL would be sent.
 *
 * `@gauzy/core` is replaced by its migration helpers module, which is what the migrations import from it: the barrel
 * boots the whole application. The kernel tables the new tables reference carry only the columns these cases read.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { ColumnNumericTransformerPipe } from '@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe';
import { CreateCatalogTables1791000000100 } from './migrations/1791000000100-CreateCatalogTables';
import { CreateItemMasterTables1791000022110 } from './migrations/1791000022110-CreateItemMasterTables';
import { ExtendProductRelation1791000022120 } from './migrations/1791000022120-ExtendProductRelation';
import { BackfillItemBarcodes1791000022130, barcodeDriftQuery } from './migrations/1791000022130-BackfillItemBarcodes';

const TENANT = 'aa000000-0000-4000-8000-000000000001';
const ACME = 'bb000000-0000-4000-8000-000000000001';
const GLOBEX = 'bb000000-0000-4000-8000-000000000002';
const PRODUCT = 'cc000000-0000-4000-8000-000000000001';
const OTHER_PRODUCT = 'cc000000-0000-4000-8000-000000000002';
const ESPRESSO_1KG = 'dd000000-0000-4000-8000-000000000001';
const ESPRESSO_500G = 'dd000000-0000-4000-8000-000000000002';
const ESPRESSO_250G = 'dd000000-0000-4000-8000-000000000003';
const GLOBEX_BEANS = 'dd000000-0000-4000-8000-000000000004';
const ESPRESSO_2KG = 'dd000000-0000-4000-8000-000000000005';
const ESPRESSO_5KG = 'dd000000-0000-4000-8000-000000000006';

const ITEM_MASTER_TABLES = [
	'brand',
	'brand_translation',
	'manufacturer',
	'item_manufacturer_part',
	'item_barcode',
	'item_attribute',
	'item_attribute_translation',
	'item_attribute_value',
	'item_attribute_value_translation',
	'item_variant_attribute',
	'item_customer_code',
	'item_code_alias',
	'item_bundle',
	'item_bundle_component',
	'item_default'
];

const KERNEL_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "product" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "product_variant" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "productId" varchar, "barcode" varchar(64), "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "deletedAt" datetime)`,
	`CREATE TABLE "unit" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "image_asset" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization_contact" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "contact_group" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "channel" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "tag" ("id" varchar PRIMARY KEY NOT NULL)`
];

interface IBarcodeRow {
	tenantId: string;
	organizationId: string;
	variantId: string;
	code: string;
	type: string;
	unitId: string | null;
	isPrimary: number;
}

describe('the item master migrations (SQLite)', () => {
	let dataSource: DataSource;
	let sequence = 0;

	async function run(direction: 'up' | 'down', migration: MigrationInterface): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await migration[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	}

	async function createItemMasterTables(): Promise<void> {
		await run('up', new CreateItemMasterTables1791000022110());
	}

	function nextId(prefix: string): string {
		sequence += 1;
		return `${prefix}000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
	}

	async function insertVariant(
		id: string,
		barcode: string | null,
		options: { organizationId?: string; createdAt?: string; deletedAt?: string } = {}
	): Promise<void> {
		await dataSource.query(
			`INSERT INTO "product_variant" ("id", "tenantId", "organizationId", "productId", "barcode", "createdAt", "deletedAt") VALUES (?, ?, ?, ?, ?, ?, ?)`,
			[
				id,
				TENANT,
				options.organizationId ?? ACME,
				PRODUCT,
				barcode,
				options.createdAt ?? '2026-01-01 00:00:00',
				options.deletedAt ?? null
			]
		);
	}

	async function insertBarcode(
		variantId: string,
		code: string,
		options: { isPrimary?: boolean; organizationId?: string; deletedAt?: string } = {}
	): Promise<void> {
		await dataSource.query(
			`INSERT INTO "item_barcode" ("id", "tenantId", "organizationId", "variantId", "code", "type", "isPrimary", "deletedAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			[
				nextId('ee'),
				TENANT,
				options.organizationId ?? ACME,
				variantId,
				code,
				'EAN_13',
				Number(options.isPrimary ?? false),
				options.deletedAt ?? null
			]
		);
	}

	async function barcodeRows(): Promise<IBarcodeRow[]> {
		return dataSource.query(
			`SELECT "tenantId", "organizationId", "variantId", "code", "type", "unitId", "isPrimary" FROM "item_barcode" ORDER BY "variantId", "code"`
		);
	}

	async function driftList(): Promise<string[]> {
		const rows: Array<{ variantId: string }> = await dataSource.query(barcodeDriftQuery('sqlite'));
		return rows.map((row) => row.variantId);
	}

	async function schema(): Promise<unknown[]> {
		return dataSource.query(`SELECT "type", "name", "sql" FROM sqlite_master ORDER BY "type", "name"`);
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
		await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?), (?)`, [ACME, GLOBEX]);
		await dataSource.query(`INSERT INTO "product" ("id") VALUES (?), (?)`, [PRODUCT, OTHER_PRODUCT]);
		await run('up', new CreateCatalogTables1791000000100());
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	describe('CreateItemMasterTables1791000022110', () => {
		it('creates every item master table', async () => {
			await createItemMasterTables();

			for (const table of ITEM_MASTER_TABLES) {
				await expect(dataSource.createQueryRunner().hasTable(table)).resolves.toBe(true);
			}
		});

		it('issues no DDL and changes no schema when it runs again', async () => {
			await createItemMasterTables();
			const before = await schema();
			const queryRunner = dataSource.createQueryRunner();
			const query = jest.spyOn(queryRunner, 'query');

			await new CreateItemMasterTables1791000022110().up(queryRunner);
			await queryRunner.release();

			const statements = query.mock.calls.map(([sql]) => sql);
			const ddl = statements.filter((sql) => /^(CREATE|ALTER|DROP)\b/.test(sql));
			expect(ddl).toEqual([]);
			await expect(schema()).resolves.toEqual(before);
		});

		it('holds a barcode once per organization among the live rows, and lets a deleted one be used again', async () => {
			await createItemMasterTables();
			await insertVariant(ESPRESSO_1KG, null);
			await insertVariant(ESPRESSO_500G, null);
			await insertVariant(GLOBEX_BEANS, null, { organizationId: GLOBEX });
			await insertBarcode(ESPRESSO_1KG, '4006381333931', { deletedAt: '2026-02-01 00:00:00' });
			await insertBarcode(ESPRESSO_1KG, '4006381333931');
			await insertBarcode(GLOBEX_BEANS, '4006381333931', { organizationId: GLOBEX });

			await expect(insertBarcode(ESPRESSO_500G, '4006381333931')).rejects.toThrow(/UNIQUE constraint failed/);
		});

		it('gives a variant one live primary barcode and any number of others', async () => {
			await createItemMasterTables();
			await insertVariant(ESPRESSO_1KG, null);
			await insertBarcode(ESPRESSO_1KG, '4006381333931', { isPrimary: true });
			await insertBarcode(ESPRESSO_1KG, '14006381333938');
			await insertBarcode(ESPRESSO_1KG, '14006381333945');

			await expect(insertBarcode(ESPRESSO_1KG, '4006381333948', { isPrimary: true })).rejects.toThrow(
				/UNIQUE constraint failed/
			);
		});

		it('removes the barcodes of a deleted variant', async () => {
			await createItemMasterTables();
			await insertVariant(ESPRESSO_1KG, null);
			await insertBarcode(ESPRESSO_1KG, '4006381333931', { isPrimary: true });

			await dataSource.query(`DELETE FROM "product_variant" WHERE "id" = ?`, [ESPRESSO_1KG]);

			await expect(barcodeRows()).resolves.toEqual([]);
		});

		it('refuses deleting a manufacturer whose part numbers are on record', async () => {
			await createItemMasterTables();
			await insertVariant(ESPRESSO_1KG, null);
			const manufacturer = nextId('ff');
			await dataSource.query(
				`INSERT INTO "manufacturer" ("id", "tenantId", "organizationId", "shortName") VALUES (?, ?, ?, ?)`,
				[manufacturer, TENANT, ACME, 'Acme Roasters']
			);
			await dataSource.query(
				`INSERT INTO "item_manufacturer_part" ("id", "tenantId", "organizationId", "variantId", "manufacturerId", "partNumber") VALUES (?, ?, ?, ?, ?, ?)`,
				[nextId('ff'), TENANT, ACME, ESPRESSO_1KG, manufacturer, 'AR-1000']
			);

			await expect(dataSource.query(`DELETE FROM "manufacturer" WHERE "id" = ?`, [manufacturer])).rejects.toThrow(
				/FOREIGN KEY constraint failed/
			);
		});

		it('stores exactly one value per range or text attribute of a variant', async () => {
			await createItemMasterTables();
			await insertVariant(ESPRESSO_1KG, null);
			const attribute = nextId('ff');
			await dataSource.query(
				`INSERT INTO "item_attribute" ("id", "tenantId", "organizationId", "code", "name", "kind") VALUES (?, ?, ?, ?, ?, ?)`,
				[attribute, TENANT, ACME, 'WEIGHT', 'Weight', 'RANGE']
			);
			const insertValue = (numericValue: number | null, textValue: string | null) =>
				dataSource.query(
					`INSERT INTO "item_variant_attribute" ("id", "tenantId", "organizationId", "variantId", "attributeId", "numericValue", "textValue") VALUES (?, ?, ?, ?, ?, ?, ?)`,
					[nextId('ff'), TENANT, ACME, ESPRESSO_1KG, attribute, numericValue, textValue]
				);

			await expect(insertValue(null, null)).rejects.toThrow(/CHECK constraint failed/);
			await expect(insertValue(1, 'one kilogram')).rejects.toThrow(/CHECK constraint failed/);
			await expect(insertValue(1, null)).resolves.toBeDefined();
		});

		it('gives a customer code exactly one owner, a customer or a customer group', async () => {
			await createItemMasterTables();
			const contact = nextId('ab');
			const group = nextId('ac');
			await dataSource.query(`INSERT INTO "organization_contact" ("id") VALUES (?)`, [contact]);
			await dataSource.query(`INSERT INTO "contact_group" ("id") VALUES (?)`, [group]);
			const insertCode = (contactId: string | null, contactGroupId: string | null, ownerKey: string) =>
				dataSource.query(
					`INSERT INTO "item_customer_code" ("id", "tenantId", "organizationId", "productId", "contactId", "contactGroupId", "ownerKey", "code") VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
					[nextId('ff'), TENANT, ACME, PRODUCT, contactId, contactGroupId, ownerKey, 'MARIE-001']
				);

			await expect(insertCode(contact, group, `contact:${contact}`)).rejects.toThrow(/CHECK constraint failed/);
			await expect(insertCode(null, null, '*')).rejects.toThrow(/CHECK constraint failed/);
			await insertCode(contact, null, `contact:${contact}`);
			await insertCode(null, group, `group:${group}`);
			await expect(insertCode(contact, null, `contact:${contact}`)).rejects.toThrow(/UNIQUE constraint failed/);
		});

		it('keeps one active version of a bundle kind per item', async () => {
			await createItemMasterTables();
			const insertBundle = (kind: string, isActive: boolean) =>
				dataSource.query(
					`INSERT INTO "item_bundle" ("id", "tenantId", "organizationId", "productId", "kind", "name", "isActive") VALUES (?, ?, ?, ?, ?, ?, ?)`,
					[nextId('ff'), TENANT, ACME, PRODUCT, kind, 'Starter kit', Number(isActive)]
				);
			await insertBundle('BUNDLE', true);
			await insertBundle('BUNDLE', false);
			await insertBundle('KIT', true);

			await expect(insertBundle('BUNDLE', true)).rejects.toThrow(/UNIQUE constraint failed/);
		});

		/** A kit of Acme with the 1 kg espresso as its component variant; returns a writer of its component lines. */
		async function kitComponents(): Promise<(quantity: unknown) => Promise<unknown>> {
			await createItemMasterTables();
			await insertVariant(ESPRESSO_1KG, null);
			const bundle = nextId('ff');
			await dataSource.query(
				`INSERT INTO "item_bundle" ("id", "tenantId", "organizationId", "productId", "kind", "name", "isActive") VALUES (?, ?, ?, ?, ?, ?, ?)`,
				[bundle, TENANT, ACME, PRODUCT, 'KIT', 'Starter kit', 1]
			);
			return (quantity: unknown) =>
				dataSource.query(
					`INSERT INTO "item_bundle_component" ("id", "tenantId", "organizationId", "bundleId", "variantId", "quantity") VALUES (?, ?, ?, ?, ?, ?)`,
					[nextId('ff'), TENANT, ACME, bundle, ESPRESSO_1KG, quantity]
				);
		}

		async function componentQuantities(): Promise<unknown[]> {
			return dataSource.query(`SELECT "quantity" FROM "item_bundle_component" ORDER BY "quantity"`);
		}

		it('refuses a bundle component whose quantity is not above zero once stored at scale 6', async () => {
			const insertRow = await kitComponents();
			const quantityColumn = new ColumnNumericTransformerPipe(6);
			const insertComponent = (quantity: number) => insertRow(quantityColumn.to(quantity));

			await expect(insertComponent(0.0000001)).rejects.toThrow(/CHECK constraint failed/);
			await expect(insertComponent(0)).rejects.toThrow(/CHECK constraint failed/);
			await expect(insertComponent(-2.5)).rejects.toThrow(/CHECK constraint failed/);
			await insertComponent(0.000001);
			await insertComponent(2.5);
			await expect(componentQuantities()).resolves.toEqual([{ quantity: 0.000001 }, { quantity: 2.5 }]);
		});

		it('refuses a quantity written without the column rounding that rounds to zero at scale 6', async () => {
			const insertRow = await kitComponents();

			await expect(insertRow(0.0000001)).rejects.toThrow(/CHECK constraint failed/);
			await expect(insertRow(0.0000004)).rejects.toThrow(/CHECK constraint failed/);
			await insertRow(0.000001);
			await insertRow(2.5);
			await expect(componentQuantities()).resolves.toEqual([{ quantity: 0.000001 }, { quantity: 2.5 }]);
		});

		it('drops the tables on the way down', async () => {
			await createItemMasterTables();

			await run('down', new CreateItemMasterTables1791000022110());

			for (const table of ITEM_MASTER_TABLES) {
				await expect(dataSource.createQueryRunner().hasTable(table)).resolves.toBe(false);
			}
		});
	});

	describe('ExtendProductRelation1791000022120', () => {
		it('adds a one-way flag and an empty ratio to the existing relations, and runs again without change', async () => {
			await dataSource.query(
				`INSERT INTO "product_relation" ("id", "tenantId", "organizationId", "productId", "relatedProductId") VALUES (?, ?, ?, ?, ?)`,
				[nextId('ff'), TENANT, ACME, PRODUCT, OTHER_PRODUCT]
			);

			await run('up', new ExtendProductRelation1791000022120());
			const before = await schema();
			await run('up', new ExtendProductRelation1791000022120());

			await expect(schema()).resolves.toEqual(before);
			await expect(
				dataSource.query(`SELECT "type", "position", "isBidirectional", "ratio" FROM "product_relation"`)
			).resolves.toEqual([{ type: 'RELATED', position: 0, isBidirectional: 0, ratio: null }]);
		});

		it('keeps its columns on SQLite when it is reverted', async () => {
			await run('up', new ExtendProductRelation1791000022120());
			const queryRunner = dataSource.createQueryRunner();

			await run('down', new ExtendProductRelation1791000022120());

			await expect(queryRunner.hasColumn('product_relation', 'isBidirectional')).resolves.toBe(true);
			await expect(queryRunner.hasColumn('product_relation', 'ratio')).resolves.toBe(true);
			await queryRunner.release();
		});
	});

	describe('BackfillItemBarcodes1791000022130', () => {
		beforeEach(async () => {
			await createItemMasterTables();
		});

		/** Runs the copy and returns the parameters of each read of the variants, and how many inserts it sent. */
		async function copyRecorded(
			migration: BackfillItemBarcodes1791000022130
		): Promise<{ reads: unknown[]; inserts: number }> {
			const queryRunner = dataSource.createQueryRunner();
			const query = jest.spyOn(queryRunner, 'query');
			try {
				await migration.up(queryRunner);
			} finally {
				await queryRunner.release();
			}
			const calls = query.mock.calls;
			const readCalls = calls.filter(([sql]) => sql.includes('AS "code"'));
			const reads = readCalls.map(([, parameters]) => parameters ?? []);
			const inserts = calls.filter(([sql]) => sql.startsWith('INSERT INTO "item_barcode"'));
			return { reads, inserts: inserts.length };
		}

		it('copies a variant barcode as its primary internal barcode and leaves the column as it was', async () => {
			await insertVariant(ESPRESSO_1KG, '4006381333931');

			await run('up', new BackfillItemBarcodes1791000022130());

			await expect(barcodeRows()).resolves.toEqual([
				{
					tenantId: TENANT,
					organizationId: ACME,
					variantId: ESPRESSO_1KG,
					code: '4006381333931',
					type: 'INTERNAL',
					unitId: null,
					isPrimary: 1
				}
			]);
			await expect(dataSource.query(`SELECT "barcode" FROM "product_variant"`)).resolves.toEqual([
				{ barcode: '4006381333931' }
			]);
			await expect(driftList()).resolves.toEqual([]);
		});

		it('copies a barcode two variants share for the oldest only, and lists the other on the drift list', async () => {
			await insertVariant(ESPRESSO_500G, '4006381333931', { createdAt: '2026-03-01 00:00:00' });
			await insertVariant(ESPRESSO_1KG, '4006381333931', { createdAt: '2026-01-01 00:00:00' });

			await run('up', new BackfillItemBarcodes1791000022130());

			const rows = await barcodeRows();
			expect(rows.map((row) => row.variantId)).toEqual([ESPRESSO_1KG]);
			await expect(driftList()).resolves.toEqual([ESPRESSO_500G]);
			await expect(
				dataSource.query(`SELECT "id", "barcode" FROM "product_variant" ORDER BY "id"`)
			).resolves.toEqual([
				{ id: ESPRESSO_1KG, barcode: '4006381333931' },
				{ id: ESPRESSO_500G, barcode: '4006381333931' }
			]);
		});

		it('breaks a tie between variants created at the same moment by their id', async () => {
			await insertVariant(ESPRESSO_500G, '4006381333931');
			await insertVariant(ESPRESSO_1KG, '4006381333931');

			await run('up', new BackfillItemBarcodes1791000022130());

			const rows = await barcodeRows();
			expect(rows.map((row) => row.variantId)).toEqual([ESPRESSO_1KG]);
			await expect(driftList()).resolves.toEqual([ESPRESSO_500G]);
		});

		it('copies a barcode for each organization that holds it', async () => {
			await insertVariant(ESPRESSO_1KG, '4006381333931');
			await insertVariant(GLOBEX_BEANS, '4006381333931', { organizationId: GLOBEX });

			await run('up', new BackfillItemBarcodes1791000022130());

			const rows = await barcodeRows();
			expect(rows.map((row) => [row.variantId, row.organizationId])).toEqual([
				[ESPRESSO_1KG, ACME],
				[GLOBEX_BEANS, GLOBEX]
			]);
		});

		it('leaves out deleted variants and empty barcodes', async () => {
			await insertVariant(ESPRESSO_1KG, '4006381333931', { deletedAt: '2026-02-01 00:00:00' });
			await insertVariant(ESPRESSO_500G, '');
			await insertVariant(ESPRESSO_250G, null);

			await run('up', new BackfillItemBarcodes1791000022130());

			await expect(barcodeRows()).resolves.toEqual([]);
			await expect(driftList()).resolves.toEqual([]);
		});

		it('leaves a variant that already has a barcode row, and a code another row holds, as they are', async () => {
			await insertVariant(ESPRESSO_1KG, '4006381333931');
			await insertVariant(ESPRESSO_500G, '4006381333948');
			await insertVariant(ESPRESSO_250G, '4006381333955');
			await insertBarcode(ESPRESSO_1KG, '14006381333938', { isPrimary: true });
			await insertBarcode(ESPRESSO_1KG, '4006381333948');

			await run('up', new BackfillItemBarcodes1791000022130());

			const rows = await barcodeRows();
			expect(rows.map((row) => [row.variantId, row.code, row.type])).toEqual([
				[ESPRESSO_1KG, '14006381333938', 'EAN_13'],
				[ESPRESSO_1KG, '4006381333948', 'EAN_13'],
				[ESPRESSO_250G, '4006381333955', 'INTERNAL']
			]);
			await expect(driftList()).resolves.toEqual([ESPRESSO_1KG, ESPRESSO_500G]);
		});

		it('copies more variants than one statement holds', async () => {
			const variants = Array.from({ length: 230 }, () => nextId('de'));
			for (const [index, variantId] of variants.entries()) {
				await insertVariant(variantId, String(4000000000000 + index));
			}

			await run('up', new BackfillItemBarcodes1791000022130());

			await expect(dataSource.query(`SELECT COUNT(*) AS "count" FROM "item_barcode"`)).resolves.toEqual([
				{ count: 230 }
			]);
			await expect(driftList()).resolves.toEqual([]);
		});

		it('reads the variants once however many inserts the copy takes', async () => {
			const variants = Array.from({ length: 230 }, () => nextId('de'));
			for (const [index, variantId] of variants.entries()) {
				await insertVariant(variantId, String(4000000000000 + index));
			}

			const { reads, inserts } = await copyRecorded(new BackfillItemBarcodes1791000022130());

			expect(inserts).toBe(3);
			expect(reads).toEqual([[]]);
		});

		it('copies the same rows page after page, a barcode shared across two pages included', async () => {
			await insertVariant(ESPRESSO_1KG, '4006381333931', { createdAt: '2026-03-01 00:00:00' });
			await insertVariant(ESPRESSO_500G, '4006381333948');
			await insertVariant(ESPRESSO_250G, '4006381333955');
			await insertVariant(ESPRESSO_2KG, '4006381333931');
			await insertVariant(ESPRESSO_5KG, '4006381333948', { createdAt: '2026-03-01 00:00:00' });
			const migration = new BackfillItemBarcodes1791000022130();
			migration.pageSize = 2;

			const { reads } = await copyRecorded(migration);

			const rows = await barcodeRows();
			expect(rows.map((row) => [row.variantId, row.code])).toEqual([
				[ESPRESSO_500G, '4006381333948'],
				[ESPRESSO_250G, '4006381333955'],
				[ESPRESSO_2KG, '4006381333931']
			]);
			await expect(driftList()).resolves.toEqual([ESPRESSO_1KG, ESPRESSO_5KG]);
			expect(reads).toEqual([[], [ESPRESSO_250G]]);

			await copyRecorded(migration);

			await expect(barcodeRows()).resolves.toEqual(rows);
		});

		it('copies nothing twice when it runs again', async () => {
			await insertVariant(ESPRESSO_1KG, '4006381333931');
			await insertVariant(ESPRESSO_500G, '4006381333931', { createdAt: '2026-03-01 00:00:00' });

			await run('up', new BackfillItemBarcodes1791000022130());
			const first = await barcodeRows();
			await run('up', new BackfillItemBarcodes1791000022130());

			await expect(barcodeRows()).resolves.toEqual(first);
			await expect(driftList()).resolves.toEqual([ESPRESSO_500G]);
		});

		it('keeps the copied barcodes when it is reverted', async () => {
			await insertVariant(ESPRESSO_1KG, '4006381333931');
			await run('up', new BackfillItemBarcodes1791000022130());

			await run('down', new BackfillItemBarcodes1791000022130());

			await expect(barcodeRows()).resolves.toHaveLength(1);
		});

		it('copies nothing on a database without the variant barcode column', async () => {
			await dataSource.query(`DROP TABLE "product_variant"`);
			await dataSource.query(`CREATE TABLE "product_variant" ("id" varchar PRIMARY KEY NOT NULL)`);

			await run('up', new BackfillItemBarcodes1791000022130());

			await expect(barcodeRows()).resolves.toEqual([]);
		});
	});
});

interface IRecordedRunner {
	readonly queryRunner: QueryRunner;
	readonly statements: string[];
}

interface IRecordingOptions {
	readonly tablesExist?: boolean;
	/** The rows a statement reads; none means an empty answer. */
	readonly answer?: (sql: string) => unknown[] | undefined;
}

/**
 * A runner for a database this machine has no server for: it records each statement, answers the table probe as
 * given, finds no index, constraint or column unless `answer` says otherwise, and reads no rows.
 */
function recordingRunner(type: string, options: IRecordingOptions = {}): IRecordedRunner {
	const statements: string[] = [];
	const query = async (sql: string) => {
		statements.push(sql);
		return options.answer?.(sql) ?? [];
	};
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => options.tablesExist ?? true,
		query
	} as unknown as QueryRunner;

	return { queryRunner, statements };
}

describe('CreateItemMasterTables1791000022110 on PostgreSQL and MySQL', () => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	async function statementsOf(type: string): Promise<string[]> {
		const { queryRunner, statements } = recordingRunner(type, { tablesExist: false });
		await new CreateItemMasterTables1791000022110().up(queryRunner);
		return statements;
	}

	it('holds the live rules as partial unique indexes on PostgreSQL', async () => {
		const statements = await statementsOf('postgres');

		expect(statements).toContain(
			'CREATE UNIQUE INDEX "UQ_item_barcode_primary" ON "item_barcode" ("variantId") WHERE "isPrimary" = true AND "deletedAt" IS NULL'
		);
		expect(statements).toContain(
			'ALTER TABLE "item_manufacturer_part" ADD CONSTRAINT "FK_item_manufacturer_part_manufacturer" FOREIGN KEY ("manufacturerId") REFERENCES "manufacturer"("id") ON DELETE RESTRICT ON UPDATE NO ACTION'
		);
		expect(statements.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'))).toHaveLength(
			ITEM_MASTER_TABLES.length
		);
	});

	it('holds the live rules through stored keys on MySQL, which has no partial index', async () => {
		const statements = await statementsOf('mysql');
		const barcodeTable = statements.find((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS `item_barcode`'));

		expect(barcodeTable).toContain(
			"`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED"
		);
		expect(barcodeTable).toContain(
			'`isPrimaryKey` tinyint GENERATED ALWAYS AS (IF(`isPrimary` = 1 AND `deletedAt` IS NULL, 1, NULL)) STORED'
		);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `UQ_item_barcode_org_code` ON `item_barcode` (`organizationId`, `code`, `deletedKey`)'
		);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `UQ_item_barcode_primary` ON `item_barcode` (`variantId`, `isPrimaryKey`)'
		);
		const created = statements.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'));
		expect(created).toHaveLength(ITEM_MASTER_TABLES.length);
		expect(created.every((sql) => sql.endsWith('ENGINE=InnoDB'))).toBe(true);
	});

	it('holds a positive bundle component quantity on PostgreSQL and MySQL', async () => {
		const postgres = await statementsOf('postgres');
		const mysql = await statementsOf('mysql');

		const postgresTable = postgres.find((sql) =>
			sql.startsWith('CREATE TABLE IF NOT EXISTS "item_bundle_component"')
		);
		const mysqlTable = mysql.find((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS `item_bundle_component`'));
		expect(postgresTable).toContain(
			'CONSTRAINT "CHK_item_bundle_component_positive_quantity" CHECK ("quantity" > 0)'
		);
		expect(mysqlTable).toContain('CONSTRAINT `CHK_item_bundle_component_positive_quantity` CHECK (`quantity` > 0)');
	});

	it('creates every column a MySQL unique index names, its stored keys included', async () => {
		const statements = await statementsOf('mysql');
		const uniqueIndexes = statements.filter((sql) => sql.startsWith('CREATE UNIQUE INDEX'));

		expect(uniqueIndexes.length).toBeGreaterThan(0);
		for (const index of uniqueIndexes) {
			const [, tableName, tuple] = /ON `([a-z_]+)` \((.*)\)$/.exec(index) ?? [];
			const tableDdl = statements.find((sql) => sql.startsWith(`CREATE TABLE IF NOT EXISTS \`${tableName}\``));
			const columns = tuple.split(', ');
			const missing = columns.filter((name) => !tableDdl?.includes(`${name} `));
			expect({ index, missing }).toEqual({ index, missing: [] });
		}
	});
});

describe('BackfillItemBarcodes1791000022130 on MySQL', () => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	/**
	 * A MySQL database holding one variant to copy: the barcode column is there, the lock answers as given, the first
	 * read of the variants returns the variant, and `failOn` makes the first statement matching it throw.
	 */
	function mysqlRunner(options: { acquired?: number; failOn?: RegExp } = {}): IRecordedRunner {
		let holdersRead = false;
		const answer = (sql: string) => {
			if (options.failOn?.test(sql)) {
				throw new Error('write refused');
			}
			if (sql.includes('DATABASE()')) {
				return [{ database: 'gauzy_acme' }];
			}
			if (sql.includes('GET_LOCK')) {
				return [{ acquired: options.acquired ?? 1 }];
			}
			if (sql.includes('information_schema.COLUMNS')) {
				return [{ present: 1 }];
			}
			const readsHolders = sql.includes('AS `code`');
			if (readsHolders && !holdersRead) {
				holdersRead = true;
				return [{ variantId: ESPRESSO_1KG, tenantId: TENANT, organizationId: ACME, code: '4006381333931' }];
			}
			return undefined;
		};
		return recordingRunner('mysql', { answer });
	}

	it('holds the named lock from before it reads the variants to after its last insert', async () => {
		const { queryRunner, statements } = mysqlRunner();

		await new BackfillItemBarcodes1791000022130().up(queryRunner);

		const lock = statements.indexOf('SELECT GET_LOCK(?, ?) AS `acquired`');
		const firstRead = statements.findIndex((sql) => sql.includes('FROM `product_variant`'));
		const insert = statements.findIndex((sql) => sql.startsWith('INSERT INTO `item_barcode`'));
		expect(lock).toBeGreaterThanOrEqual(0);
		expect(firstRead).toBeGreaterThan(lock);
		expect(insert).toBeGreaterThan(firstRead);
		expect(statements[statements.length - 1]).toBe('SELECT RELEASE_LOCK(?)');
		expect(statements.filter((sql) => sql.includes('_LOCK('))).toHaveLength(2);
	});

	it('reads every page of the variants inside the named lock', async () => {
		const { queryRunner, statements } = mysqlRunner();
		const migration = new BackfillItemBarcodes1791000022130();
		migration.pageSize = 1;

		await migration.up(queryRunner);

		const reads = statements.filter((sql) => sql.includes('AS `code`'));
		const lock = statements.indexOf('SELECT GET_LOCK(?, ?) AS `acquired`');
		const firstRead = statements.indexOf(reads[0]);
		const lastRead = statements.lastIndexOf(reads[reads.length - 1]);
		const release = statements.lastIndexOf('SELECT RELEASE_LOCK(?)');
		expect(reads).toHaveLength(2);
		expect(reads[1]).toContain('v.`id` > ?');
		expect(lock).toBeGreaterThanOrEqual(0);
		expect(firstRead).toBeGreaterThan(lock);
		expect(release).toBeGreaterThan(lastRead);
	});

	it('releases the lock when an insert fails', async () => {
		const { queryRunner, statements } = mysqlRunner({ failOn: /^INSERT INTO/ });

		await expect(new BackfillItemBarcodes1791000022130().up(queryRunner)).rejects.toThrow('write refused');

		expect(statements[statements.length - 1]).toBe('SELECT RELEASE_LOCK(?)');
	});

	it('reads and writes nothing when the lock cannot be taken', async () => {
		const { queryRunner, statements } = mysqlRunner({ acquired: 0 });

		await expect(new BackfillItemBarcodes1791000022130().up(queryRunner)).rejects.toThrow(
			databaseScopedMysqlLockName('gauzy-catalog:migrations', 'gauzy_acme')
		);

		expect(statements.some((sql) => sql.includes('`product_variant` v'))).toBe(false);
		expect(statements[statements.length - 1]).toBe('SELECT GET_LOCK(?, ?) AS `acquired`');
	});
});
