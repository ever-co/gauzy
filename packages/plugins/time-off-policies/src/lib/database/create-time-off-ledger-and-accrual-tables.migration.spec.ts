/**
 * The ledger, assignment and accrual tables on a real SQLite database (up, up again, down, up again, the unique rules
 * and what a deletion takes with it), and spelled for PostgreSQL and MySQL through a runner that records each
 * statement.
 */
// The core barrel boots the whole application graph; the migration calls only its migration helpers.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	...jest.requireActual('@gauzy/core/src/lib/database/core-table')
}));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import {
	CreateTimeOffLedgerAndAccrualTables1791000097100,
	TIME_OFF_LEDGER_AND_ACCRUAL_TABLES
} from './migrations/1791000097100-CreateTimeOffLedgerAndAccrualTables';
import { ITimeOffTable } from './time-off-policies-tables';

/** The columns of `TenantOrganizationBaseEntity`, which every table carries first. */
const BASE_COLUMNS = [
	'deletedAt',
	'createdAt',
	'updatedAt',
	'createdByUserId',
	'updatedByUserId',
	'deletedByUserId',
	'id',
	'isActive',
	'isArchived',
	'archivedAt',
	'tenantId',
	'organizationId'
];

/** The platform tables the foreign keys name, as stand-ins with the one column they reference. */
const PLATFORM_TABLES = ['employee', 'organization', 'tenant', 'time_off_balance', 'time_off_policy'];

const LONGEST_POSTGRES_NAME = 63;

const migration = () => new CreateTimeOffLedgerAndAccrualTables1791000097100();

/** A PostgreSQL or MySQL runner that records each statement and answers every probe "not there yet". */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('CreateTimeOffLedgerAndAccrualTables1791000097100', () => {
	it('creates four tables, each once and after the ones it names', () => {
		expect(TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.map((table) => table.name)).toEqual([
			'time_off_ledger_entry',
			'time_off_assignment_rule',
			'time_off_policy_assignment',
			'time_off_accrual_line'
		]);
	});

	it('indexes every column a foreign key starts from, so that deleting the row it names reads no whole table', () => {
		const unindexed = TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.flatMap((table) => {
			const firstColumns = table.indexes.map(({ columns }) => columns[0]);
			return table.foreignKeys
				.filter(({ column }) => !firstColumns.includes(column))
				.map(({ column }) => `${table.name}.${column}`);
		});

		expect(unindexed).toEqual([]);
	});

	it('gives every index and foreign key a name PostgreSQL keeps whole, used once', () => {
		const names = TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.flatMap((table) => [
			...table.indexes.map(({ name }) => name),
			...table.foreignKeys.map(({ name }) => name)
		]);

		expect(names.filter((name) => name.length > LONGEST_POSTGRES_NAME)).toEqual([]);
		expect(new Set(names).size).toBe(names.length);
	});

	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let ids: Record<string, string>;

		const columnsOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("${table}")`);
			return rows.map((row) => row.name);
		};
		const indexesOf = async (table: string): Promise<Record<string, string>> => {
			const rows: Array<{ name: string; sql: string }> = await dataSource.query(
				`SELECT "name", "sql" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = ? AND "sql" IS NOT NULL`,
				[table]
			);
			return Object.fromEntries(rows.map((row) => [row.name, row.sql]));
		};
		const foreignKeysOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ from: string; table: string; on_delete: string }> = await dataSource.query(
				`PRAGMA foreign_key_list("${table}")`
			);
			return rows.map((row) => `${row.from} -> ${row.table} ${row.on_delete}`).sort();
		};
		const tablesInDatabase = async (): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' ORDER BY "name"`
			);
			return rows.map((row) => row.name);
		};
		const schema = async (): Promise<Record<string, unknown>> => {
			const tables: Record<string, unknown> = {};
			for (const { name } of TIME_OFF_LEDGER_AND_ACCRUAL_TABLES) {
				tables[name] = [await columnsOf(name), await indexesOf(name), await foreignKeysOf(name)];
			}
			return tables;
		};
		/** Inserts one row of the organization the platform rows belong to, and answers its id. */
		const insert = async (table: string, values: Record<string, unknown>): Promise<string> => {
			const row: Record<string, unknown> = {
				id: randomUUID(),
				tenantId: ids['tenant'],
				organizationId: ids['organization'],
				...values
			};
			const columns = Object.keys(row);
			await dataSource.query(
				`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
				Object.values(row)
			);
			return String(row['id']);
		};
		const remove = (table: string, id: string) => dataSource.query(`DELETE FROM "${table}" WHERE "id" = ?`, [id]);
		const rowsOf = (table: string, columns: string[]) =>
			dataSource.query(`SELECT ${columns.map((column) => `"${column}"`).join(', ')} FROM "${table}"`);

		const ledgerEntry = (values: Record<string, unknown> = {}) => ({
			balanceId: ids['time_off_balance'],
			employeeId: ids['employee'],
			policyId: ids['time_off_policy'],
			kind: 'GRANT',
			amount: 25,
			effectiveDate: '2026-01-01',
			actorType: 'User',
			idempotencyKey: 'grant:2026',
			...values
		});
		const accrualLine = (values: Record<string, unknown> = {}) => ({
			balanceId: ids['time_off_balance'],
			employeeId: ids['employee'],
			policyId: ids['time_off_policy'],
			periodFrom: '2026-01-01',
			periodTo: '2026-01-31',
			dueDate: '2026-01-31',
			amount: 2.08,
			status: 'PLANNED',
			source: 'SCHEDULE',
			...values
		});
		const assignment = (values: Record<string, unknown> = {}) => ({
			employeeId: ids['employee'],
			policyId: ids['time_off_policy'],
			startDate: '2026-01-01',
			source: 'MANUAL',
			...values
		});

		beforeEach(async () => {
			directory = mkdtempSync(join(tmpdir(), 'gauzy-time-off-policies-'));
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: join(directory, 'test.sqlite3'),
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query('PRAGMA foreign_keys = ON');
			ids = {};
			for (const table of PLATFORM_TABLES) {
				ids[table] = randomUUID();
				await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
				await dataSource.query(`INSERT INTO "${table}" ("id") VALUES (?)`, [ids[table]]);
			}
			queryRunner = dataSource.createQueryRunner();
			await migration().up(queryRunner);
		});

		afterEach(async () => {
			await queryRunner?.release();
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			rmSync(directory, { recursive: true, force: true });
		});

		it.each(TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.map((table) => [table.name, table] as [string, ITimeOffTable]))(
			'creates %s with the base columns, its own, its indexes and its foreign keys',
			async (name, table) => {
				expect(await columnsOf(name)).toEqual([...BASE_COLUMNS, ...table.columns.map((column) => column.name)]);

				const indexes = await indexesOf(name);
				expect(Object.keys(indexes).sort()).toEqual(
					[
						`IDX_${name}_tenant`,
						`IDX_${name}_organization`,
						`IDX_${name}_is_active`,
						`IDX_${name}_is_archived`,
						...table.indexes.map((index) => index.name)
					].sort()
				);
				for (const index of table.indexes) {
					expect(indexes[index.name].startsWith('CREATE UNIQUE INDEX')).toBe(index.unique === true);
				}
				expect(await foreignKeysOf(name)).toEqual(
					[
						...table.foreignKeys.map((key) => `${key.column} -> ${key.references} ${key.onDelete}`),
						'organizationId -> organization CASCADE',
						'tenantId -> tenant CASCADE'
					].sort()
				);
			}
		);

		it('changes nothing when it runs a second time, and keeps the rows', async () => {
			const before = await schema();
			await insert('time_off_ledger_entry', ledgerEntry());

			await migration().up(queryRunner);

			expect(await schema()).toEqual(before);
			expect(await rowsOf('time_off_ledger_entry', ['amount'])).toEqual([{ amount: 25 }]);
		});

		it('completes a run that stopped half way', async () => {
			const before = await schema();
			await dataSource.query('DROP TABLE "time_off_accrual_line"');
			await dataSource.query('DROP INDEX "IDX_time_off_ledger_entry_balance_date"');

			await migration().up(queryRunner);

			expect(await schema()).toEqual(before);
		});

		it('drops its own tables on the way down, and comes back up the same', async () => {
			const before = await schema();

			await migration().down(queryRunner);
			expect(await tablesInDatabase()).toEqual(PLATFORM_TABLES);

			await migration().up(queryRunner);
			expect(await schema()).toEqual(before);
		});

		it('takes one ledger entry per key in a tenant, and the same key in another tenant', async () => {
			await insert('time_off_ledger_entry', ledgerEntry());

			await expect(insert('time_off_ledger_entry', ledgerEntry())).rejects.toThrow(/UNIQUE/);

			const other = randomUUID();
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [other]);
			await expect(insert('time_off_ledger_entry', ledgerEntry({ tenantId: other }))).resolves.toBeDefined();
		});

		it('takes one open assignment of a policy to an employee, and any number of ended ones', async () => {
			const liveKey = `${ids['employee']}:${ids['time_off_policy']}`;
			const ended = { startDate: '2024-01-01', endDate: '2024-12-31' };
			await insert('time_off_policy_assignment', assignment(ended));
			await insert('time_off_policy_assignment', assignment(ended));
			const open = await insert('time_off_policy_assignment', assignment({ liveKey }));

			await expect(insert('time_off_policy_assignment', assignment({ liveKey }))).rejects.toThrow(/UNIQUE/);

			await dataSource.query(
				`UPDATE "time_off_policy_assignment" SET "endDate" = '2026-06-30', "liveKey" = NULL WHERE "id" = ?`,
				[open]
			);
			await expect(insert('time_off_policy_assignment', assignment({ liveKey }))).resolves.toBeDefined();
		});

		it('takes one accrual line per balance and period', async () => {
			await insert('time_off_accrual_line', accrualLine());

			await expect(insert('time_off_accrual_line', accrualLine({ status: 'GRANTED' }))).rejects.toThrow(/UNIQUE/);
			await expect(
				insert('time_off_accrual_line', accrualLine({ periodFrom: '2026-02-01', periodTo: '2026-02-28' }))
			).resolves.toBeDefined();
		});

		it('never holds up the deletion of a balance, a policy, an employee or a rule', async () => {
			const ruleId = await insert('time_off_assignment_rule', {
				name: 'Berlin office',
				priority: 1,
				policies: '[]',
				effectiveFrom: '2026-01-01'
			});
			await insert('time_off_ledger_entry', ledgerEntry());
			await insert('time_off_accrual_line', accrualLine());
			await insert('time_off_policy_assignment', assignment({ ruleId, source: 'RULE' }));

			await remove('time_off_balance', ids['time_off_balance']);
			expect(await rowsOf('time_off_ledger_entry', ['id'])).toEqual([]);
			expect(await rowsOf('time_off_accrual_line', ['id'])).toEqual([]);

			// The assignment stays in force without the rule that created it.
			await remove('time_off_assignment_rule', ruleId);
			expect(await rowsOf('time_off_policy_assignment', ['source', 'ruleId'])).toEqual([
				{ source: 'RULE', ruleId: null }
			]);

			await remove('time_off_policy', ids['time_off_policy']);
			expect(await rowsOf('time_off_policy_assignment', ['id'])).toEqual([]);
			await expect(remove('employee', ids['employee'])).resolves.toBeDefined();
		});
	});

	describe.each(['postgres', 'mysql'] as const)('on %s', (type) => {
		const quote = (name: string) => ({ postgres: `"${name}"`, mysql: `\`${name}\`` })[type];
		let statements: string[];

		beforeEach(async () => {
			const recorder = recordingRunner(type);
			await migration().up(recorder.queryRunner);
			statements = recorder.statements;
		});

		it('creates each table with every column in the type of the dialect', () => {
			const creations = statements.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'));

			expect(creations).toHaveLength(TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.length);
			TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.forEach((table, position) => {
				const creation = creations[position];
				expect(creation.startsWith(`CREATE TABLE IF NOT EXISTS ${quote(table.name)} (`)).toBe(true);
				table.columns.forEach((column) => {
					const nullability = column.nullable ? '' : ' NOT NULL';
					expect(creation).toContain(`${quote(column.name)} ${column.type[type]}${nullability}`);
				});
			});
		});

		it('adds each index and each foreign key once', () => {
			const indexes = statements.filter((sql) => /^CREATE (UNIQUE )?INDEX/.test(sql));
			const foreignKeys = statements.filter((sql) => sql.includes('ADD CONSTRAINT'));
			const ownIndexes = TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.flatMap((table) => table.indexes);
			const ownForeignKeys = TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.flatMap((table) => table.foreignKeys);

			expect(indexes).toHaveLength(ownIndexes.length + 4 * TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.length);
			expect(foreignKeys).toHaveLength(ownForeignKeys.length + 2 * TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.length);
			ownForeignKeys.forEach((key) => {
				const added = foreignKeys.find((sql) => sql.includes(quote(key.name)));
				expect(added).toContain(`REFERENCES ${quote(key.references)}`);
				expect(added).toContain(`ON DELETE ${key.onDelete}`);
			});
		});

		it('keeps each unique rule on its columns alone, the same on every database', () => {
			for (const index of TIME_OFF_LEDGER_AND_ACCRUAL_TABLES.flatMap((table) => table.indexes)) {
				if (index.unique) {
					const creation = statements.find(
						(sql) => sql.startsWith(`CREATE UNIQUE INDEX`) && sql.includes(quote(index.name))
					);
					expect(creation).toContain(`(${index.columns.map(quote).join(', ')})`);
					expect(creation).not.toContain('WHERE');
				}
			}
		});

		it('takes the lock of the set, on PostgreSQL', () => {
			const locks = statements.filter((sql) => sql.includes('pg_advisory_xact_lock'));

			expect(locks).toHaveLength({ postgres: 1, mysql: 0 }[type]);
		});
	});
});
