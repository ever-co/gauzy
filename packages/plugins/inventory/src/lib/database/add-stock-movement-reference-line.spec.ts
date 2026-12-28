/**
 * The document line of a stock movement: on a real SQLite database that holds the ledger as it was created, and
 * spelled for PostgreSQL and MySQL through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { CreateInventoryTables1791000000161 } from './migrations/1791000000161-CreateInventoryTables';
import { AddStockMovementReferenceLine1791000085120 } from './migrations/1791000085120-AddStockMovementReferenceLine';

const INDEX = 'IDX_stock_movement_reference_line';
const LINE = '00000000-0000-4000-8000-0000000000a1';

describe('AddStockMovementReferenceLine1791000085120', () => {
	const migration = new AddStockMovementReferenceLine1791000085120();

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;

		/** The DDL of the ledger table, its indexes and its triggers, as the database keeps it. */
		const schema = () =>
			dataSource.query(
				`SELECT "type", "name", "sql" FROM "sqlite_master" WHERE "tbl_name" = 'stock_movement' ORDER BY "name"`
			);

		const columnNames = async () => {
			const columns: { name: string }[] = await dataSource.query(`PRAGMA table_info("stock_movement")`);

			return columns.map((column) => column.name);
		};

		const insertMovement = async (id: string, lineId?: string) => {
			const columns = ['id', 'warehouseId', 'variantId', 'type', 'quantity', 'quantityBefore', 'quantityAfter'];
			columns.push('reservedBefore', 'reservedAfter', 'referenceType', 'referenceId');
			const values: unknown[] = [
				id,
				'warehouse',
				'variant',
				'RECEIPT',
				5,
				0,
				5,
				0,
				0,
				'GOODS_RECEIPT',
				'receipt'
			];
			if (lineId) {
				columns.push('referenceLineId');
				values.push(lineId);
			}
			await dataSource.query(
				`INSERT INTO "stock_movement" (${columns.map((column) => `"${column}"`).join(', ')})
				 VALUES (${columns.map(() => '?').join(', ')})`,
				values
			);
		};

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-stock-reference-line-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
			);
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: dbPath,
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			// The warehouse and variant tables belong to other packages; a movement here only needs their ids.
			await dataSource.query('PRAGMA foreign_keys = OFF');
			queryRunner = dataSource.createQueryRunner();
			await new CreateInventoryTables1791000000161().up(queryRunner);
			await insertMovement('before');
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
			fs.rmSync(dbPath, { force: true });
		});

		it('adds the nullable column and its index, and keeps the movements written before', async () => {
			await migration.up(queryRunner);

			const columns = await dataSource.query(`PRAGMA table_info("stock_movement")`);
			expect(columns.find((column: { name: string }) => column.name === 'referenceLineId')).toMatchObject({
				type: 'varchar',
				notnull: 0,
				dflt_value: null
			});
			const indexed = await dataSource.query(`PRAGMA index_info("${INDEX}")`);
			expect(indexed.map((column: { name: string }) => column.name)).toEqual(['referenceLineId']);

			await insertMovement('after', LINE);
			expect(
				await dataSource.query(`SELECT "id", "referenceLineId" FROM "stock_movement" ORDER BY "id"`)
			).toEqual([
				{ id: 'after', referenceLineId: LINE },
				{ id: 'before', referenceLineId: null }
			]);
		});

		it('changes nothing when it runs again', async () => {
			await migration.up(queryRunner);
			const once = await schema();

			await migration.up(queryRunner);

			expect(await schema()).toEqual(once);
		});

		it('leaves the ledger append-only', async () => {
			await migration.up(queryRunner);

			await expect(dataSource.query(`UPDATE "stock_movement" SET "referenceLineId" = ?`, [LINE])).rejects.toThrow(
				'stock_movement is append-only'
			);
		});

		it('takes the column and the index away again, and can be reverted twice', async () => {
			const before = await columnNames();
			await migration.up(queryRunner);

			await migration.down(queryRunner);
			await migration.down(queryRunner);

			expect(await columnNames()).toEqual(before);
			expect((await schema()).map((entry: { name: string }) => entry.name)).not.toContain(INDEX);
			expect(await dataSource.query(`SELECT "id" FROM "stock_movement"`)).toEqual([{ id: 'before' }]);
		});
	});

	/** A runner for a dialect that is not served here: it records each statement and answers every one with `rows`. */
	function recordingRunner(type: 'postgres' | 'mysql', rows: unknown[] = []) {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			query: async (sql: string) => {
				statements.push(sql);
				return rows;
			}
		} as unknown as QueryRunner;
		return { queryRunner, statements };
	}

	it('takes the inventory lock and adds a uuid with a partial index on PostgreSQL', async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await migration.up(queryRunner);

		expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
		expect(statements).toContain('ALTER TABLE "stock_movement" ADD COLUMN "referenceLineId" uuid');
		expect(statements).toContain(
			`CREATE INDEX "${INDEX}" ON "stock_movement" ("referenceLineId") WHERE "referenceLineId" IS NOT NULL`
		);
	});

	it('adds a nullable id with a plain index on MySQL', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await migration.up(queryRunner);

		expect(statements).toContain('ALTER TABLE `stock_movement` ADD COLUMN `referenceLineId` varchar(36) NULL');
		expect(statements).toContain(`CREATE INDEX \`${INDEX}\` ON \`stock_movement\` (\`referenceLineId\`)`);
	});

	it('names the table when it drops the index on MySQL', async () => {
		const { queryRunner, statements } = recordingRunner('mysql', [{ present: 1 }]);

		await migration.down(queryRunner);

		expect(statements.filter((sql) => !sql.trimStart().startsWith('SELECT'))).toEqual([
			`DROP INDEX \`${INDEX}\` ON \`stock_movement\``,
			'ALTER TABLE `stock_movement` DROP COLUMN `referenceLineId`'
		]);
	});
});
