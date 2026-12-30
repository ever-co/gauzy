import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { tenantOrganizationBaseColumns } from './migration-helpers';
import { AddExpenseClaimColumns1791000025900 } from './migrations/1791000025900-AddExpenseClaimColumns';

/**
 * The three columns that let an expense belong to a claim, run for real on SQLite against the expense table as it is
 * before the migration: every stored expense keeps its values and states nothing in the new columns.
 */

const COLUMNS = ['approvalState', 'source', 'expenseClaimId'];
const INDEXES = {
	IDX_expense_organization_approval_state: ['organizationId', 'approvalState'],
	IDX_expense_expense_claim: ['expenseClaimId']
};

interface ITableColumn {
	name: string;
	type: string;
	notnull: number;
	dflt_value: string | null;
}

describe('AddExpenseClaimColumns1791000025900 on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-expense-claim-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query(
			`CREATE TABLE "expense" (${tenantOrganizationBaseColumns('sqlite')}, "amount" numeric NOT NULL, "currency" varchar NOT NULL, "status" varchar)`
		);
		await dataSource.query(
			`INSERT INTO "expense" ("id", "tenantId", "organizationId", "amount", "currency", "status") VALUES ('taxi', 'acme', 'acme-west', 24.5, 'EUR', 'PAID'), ('hotel', 'acme', 'acme-west', 310, 'EUR', NULL)`
		);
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
			await new AddExpenseClaimColumns1791000025900()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const addedColumns = async (): Promise<ITableColumn[]> =>
		(await dataSource.query('PRAGMA table_info("expense")')).filter((column: ITableColumn) =>
			COLUMNS.includes(column.name)
		);

	const claimIndexes = async (): Promise<Record<string, string[]>> => {
		const found: Record<string, string[]> = {};
		for (const { name } of await dataSource.query('PRAGMA index_list("expense")')) {
			if (name in INDEXES) {
				const columns: Array<{ name: string }> = await dataSource.query(`PRAGMA index_info("${name}")`);
				found[name] = columns.map((column) => column.name);
			}
		}
		return found;
	};

	it('adds the three columns nullable, without a default, and the two indexes', async () => {
		await run('up');

		expect(
			(await addedColumns()).map(({ name, type, notnull, dflt_value }) => [name, type, notnull, dflt_value])
		).toEqual([
			['approvalState', 'varchar(16)', 0, null],
			['source', 'varchar(16)', 0, null],
			['expenseClaimId', 'varchar', 0, null]
		]);
		expect(await claimIndexes()).toEqual(INDEXES);
	});

	it('backfills nothing: every stored expense keeps its values and reads as a direct one', async () => {
		await run('up');

		expect(
			await dataSource.query(
				`SELECT "id", "amount", "currency", "status", "approvalState", "source", "expenseClaimId" FROM "expense" ORDER BY "id"`
			)
		).toEqual([
			{
				id: 'hotel',
				amount: 310,
				currency: 'EUR',
				status: null,
				approvalState: null,
				source: null,
				expenseClaimId: null
			},
			{
				id: 'taxi',
				amount: 24.5,
				currency: 'EUR',
				status: 'PAID',
				approvalState: null,
				source: null,
				expenseClaimId: null
			}
		]);
	});

	it('is a no-op the second time: up again issues no DDL and changes nothing', async () => {
		await run('up');
		await dataSource.query(
			`UPDATE "expense" SET "approvalState" = 'DRAFT', "source" = 'CLAIM' WHERE "id" = 'taxi'`
		);
		const before = await dataSource.query('SELECT "name", "sql" FROM "sqlite_master" ORDER BY "name"');
		const statements: string[] = [];

		await run('up', (queryRunner) => {
			const query = queryRunner.query.bind(queryRunner);
			jest.spyOn(queryRunner, 'query').mockImplementation(async (sql: string, parameters?: unknown[]) => {
				statements.push(sql);
				return query(sql, parameters);
			});
		});

		// Control: the second run did look at the table before it decided there was nothing to do.
		expect(statements.length).toBeGreaterThan(0);
		expect(statements.filter((sql) => /^\s*(CREATE|ALTER|DROP|UPDATE|INSERT|DELETE)/i.test(sql))).toEqual([]);
		expect(await dataSource.query('SELECT "name", "sql" FROM "sqlite_master" ORDER BY "name"')).toEqual(before);
		expect(await dataSource.query(`SELECT "approvalState", "source" FROM "expense" WHERE "id" = 'taxi'`)).toEqual([
			{ approvalState: 'DRAFT', source: 'CLAIM' }
		]);
	});

	it('finishes a run that stopped half-way', async () => {
		await dataSource.query('ALTER TABLE "expense" ADD COLUMN "approvalState" varchar(16)');

		await run('up');

		expect((await addedColumns()).map(({ name }) => name)).toEqual(COLUMNS);
		expect(await claimIndexes()).toEqual(INDEXES);
	});

	it('drops its two indexes and three columns on down, keeps the rows, and runs up again', async () => {
		await run('up');
		await run('down');

		expect(await addedColumns()).toEqual([]);
		expect(await claimIndexes()).toEqual({});
		expect(await dataSource.query('SELECT "id", "amount" FROM "expense" ORDER BY "id"')).toEqual([
			{ id: 'hotel', amount: 310 },
			{ id: 'taxi', amount: 24.5 }
		]);

		await run('down');
		await run('up');
		expect((await addedColumns()).map(({ name }) => name)).toEqual(COLUMNS);
	});

	it('leaves a database without the expense table alone', async () => {
		await dataSource.query('DROP TABLE "expense"');

		await run('up');
		await run('down');

		expect(await dataSource.query(`SELECT "name" FROM "sqlite_master" WHERE "name" LIKE '%expense%'`)).toEqual([]);
	});
});

describe('AddExpenseClaimColumns1791000025900 on PostgreSQL and MySQL, by its statements', () => {
	/** A runner for a database this machine has no server for: it records each statement and answers `rows` to each. */
	const recording = (type: string, rows: unknown[] = []) => {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			isTransactionActive: true,
			hasTable: async () => true,
			query: async (sql: string) => {
				statements.push(sql);
				return rows;
			}
		} as unknown as QueryRunner;
		return { queryRunner, ddl: () => statements.filter((sql) => /^(CREATE|ALTER|DROP)/.test(sql)), statements };
	};

	it('takes the core lock, then adds the columns and the indexes on PostgreSQL', async () => {
		const { queryRunner, statements, ddl } = recording('postgres');

		await new AddExpenseClaimColumns1791000025900().up(queryRunner);

		expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
		expect(ddl()).toEqual([
			'ALTER TABLE "expense" ADD COLUMN "approvalState" character varying(16)',
			'ALTER TABLE "expense" ADD COLUMN "source" character varying(16)',
			'ALTER TABLE "expense" ADD COLUMN "expenseClaimId" uuid',
			'CREATE INDEX "IDX_expense_organization_approval_state" ON "expense" ("organizationId", "approvalState")',
			'CREATE INDEX "IDX_expense_expense_claim" ON "expense" ("expenseClaimId")'
		]);
	});

	it('adds them nullable on MySQL', async () => {
		const { queryRunner, ddl } = recording('mysql');

		await new AddExpenseClaimColumns1791000025900().up(queryRunner);

		expect(ddl()).toEqual([
			'ALTER TABLE `expense` ADD COLUMN `approvalState` varchar(16) NULL',
			'ALTER TABLE `expense` ADD COLUMN `source` varchar(16) NULL',
			'ALTER TABLE `expense` ADD COLUMN `expenseClaimId` varchar(36) NULL',
			'CREATE INDEX `IDX_expense_organization_approval_state` ON `expense` (`organizationId`, `approvalState`)',
			'CREATE INDEX `IDX_expense_expense_claim` ON `expense` (`expenseClaimId`)'
		]);
	});

	it('issues no DDL on either when the columns and the indexes are there', async () => {
		for (const type of ['postgres', 'mysql']) {
			const { queryRunner, ddl } = recording(type, [{ present: 1 }]);

			await new AddExpenseClaimColumns1791000025900().up(queryRunner);

			expect(ddl()).toEqual([]);
		}
	});

	it('drops the indexes before the columns on down', async () => {
		const postgres = recording('postgres', [{ present: 1 }]);
		await new AddExpenseClaimColumns1791000025900().down(postgres.queryRunner);
		expect(postgres.ddl()).toEqual([
			'DROP INDEX "IDX_expense_organization_approval_state"',
			'DROP INDEX "IDX_expense_expense_claim"',
			'ALTER TABLE "expense" DROP COLUMN "expenseClaimId"',
			'ALTER TABLE "expense" DROP COLUMN "source"',
			'ALTER TABLE "expense" DROP COLUMN "approvalState"'
		]);

		const mysql = recording('mysql', [{ present: 1 }]);
		await new AddExpenseClaimColumns1791000025900().down(mysql.queryRunner);
		expect(mysql.ddl().slice(0, 2)).toEqual([
			'DROP INDEX `IDX_expense_organization_approval_state` ON `expense`',
			'DROP INDEX `IDX_expense_expense_claim` ON `expense`'
		]);
	});

	it('refuses a database it was not written for before running anything', async () => {
		const { queryRunner, statements } = recording('mssql');

		await expect(new AddExpenseClaimColumns1791000025900().up(queryRunner)).rejects.toThrow('Unsupported database');
		expect(statements).toEqual([]);
	});
});
