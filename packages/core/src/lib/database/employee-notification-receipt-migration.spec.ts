import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { CreateEmployeeNotificationReceiptTable1791000032320 } from './migrations/1791000032320-CreateEmployeeNotificationReceiptTable';

/**
 * `employee_notification_receipt`, run for real on SQLite against minimal fixtures of the tables it references, and
 * against a fake Postgres runner for its statements: a new table whose primary key lets one claim of a notice through.
 */
const TABLE = 'employee_notification_receipt';
const TENANT = 't0000000-0000-4000-8000-000000000001';
const ORGANIZATION = 'o0000000-0000-4000-8000-000000000001';
const RECEIPT = 'r0000000-0000-4000-8000-000000000001';

describe('employee_notification_receipt migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-employee-notification-receipt-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT]);
		await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [ORGANIZATION]);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	const run = async (direction: 'up' | 'down') => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await new CreateEmployeeNotificationReceiptTable1791000032320()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const claim = async () =>
		await dataSource.query(
			`INSERT INTO "${TABLE}" ("id", "tenantId", "organizationId", "claimedAt") VALUES (?, ?, ?, datetime('now'))`,
			[RECEIPT, TENANT, ORGANIZATION]
		);

	it('creates the table with the claim and filing times, the base indexes and the foreign keys', async () => {
		await run('up');

		const columns = (await dataSource.query(`PRAGMA table_info(${TABLE})`)) as Array<{
			name: string;
			notnull: number;
		}>;
		expect(columns).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: 'id' }),
				expect.objectContaining({ name: 'tenantId' }),
				expect.objectContaining({ name: 'organizationId' }),
				expect.objectContaining({ name: 'claimedAt', notnull: 1 }),
				expect.objectContaining({ name: 'filedAt', notnull: 0 })
			])
		);
		const indexes = (await dataSource.query(`PRAGMA index_list(${TABLE})`)) as Array<{ name: string }>;
		expect(indexes.map((index) => index.name)).toEqual(
			expect.arrayContaining([
				`IDX_${TABLE}_tenant`,
				`IDX_${TABLE}_organization`,
				`IDX_${TABLE}_is_active`,
				`IDX_${TABLE}_is_archived`
			])
		);
		const foreignKeys = (await dataSource.query(`PRAGMA foreign_key_list(${TABLE})`)) as Array<{ table: string }>;
		expect(foreignKeys.map((foreignKey) => foreignKey.table).sort()).toEqual(['organization', 'tenant']);
	});

	it('lets one claim of a notice through', async () => {
		await run('up');

		await claim();

		await expect(claim()).rejects.toThrow(/UNIQUE constraint failed/);
		expect(await dataSource.query(`SELECT COUNT(*) AS "count" FROM "${TABLE}"`)).toEqual([{ count: 1 }]);
	});

	it('runs up twice, down and up again', async () => {
		await run('up');
		await claim();
		await expect(run('up')).resolves.toBeUndefined();
		expect(await dataSource.query(`SELECT COUNT(*) AS "count" FROM "${TABLE}"`)).toEqual([{ count: 1 }]);

		await run('down');
		expect(await dataSource.query(`SELECT name FROM sqlite_master WHERE name = ?`, [TABLE])).toEqual([]);

		await expect(run('up')).resolves.toBeUndefined();
		await expect(claim()).resolves.toBeDefined();
	});
});

describe('employee_notification_receipt migration on Postgres', () => {
	it('creates the table under its primary key, then the indexes and the foreign keys it lacks, and drops it on down', async () => {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type: 'postgres' } },
			isTransactionActive: false,
			query: async (sql: string) => {
				statements.push(sql);
				return [];
			}
		} as unknown as QueryRunner;
		const migration = new CreateEmployeeNotificationReceiptTable1791000032320();

		await migration.up(queryRunner);
		await migration.down(queryRunner);

		const ddl = statements.filter((sql) => /^(CREATE|ALTER|DROP)/.test(sql));
		expect(ddl[0]).toMatch(
			/^CREATE TABLE IF NOT EXISTS "employee_notification_receipt" \(.*"claimedAt" TIMESTAMP NOT NULL, "filedAt" TIMESTAMP, CONSTRAINT "PK_employee_notification_receipt_id" PRIMARY KEY \("id"\)\)$/
		);
		expect(ddl.slice(1)).toEqual([
			`CREATE INDEX "IDX_${TABLE}_tenant" ON "${TABLE}" ("tenantId")`,
			`CREATE INDEX "IDX_${TABLE}_organization" ON "${TABLE}" ("organizationId")`,
			`CREATE INDEX "IDX_${TABLE}_is_active" ON "${TABLE}" ("isActive")`,
			`CREATE INDEX "IDX_${TABLE}_is_archived" ON "${TABLE}" ("isArchived")`,
			`ALTER TABLE "${TABLE}" ADD CONSTRAINT "FK_${TABLE}_tenant" FOREIGN KEY ("tenantId") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
			`ALTER TABLE "${TABLE}" ADD CONSTRAINT "FK_${TABLE}_organization" FOREIGN KEY ("organizationId") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
			`DROP TABLE IF EXISTS "${TABLE}"`
		]);
	});

	it('refuses a database it was not written for before running anything', async () => {
		const query = jest.fn();
		const queryRunner = { connection: { options: { type: 'mssql' } }, query } as unknown as QueryRunner;

		await expect(new CreateEmployeeNotificationReceiptTable1791000032320().up(queryRunner)).rejects.toThrow(
			'Unsupported database'
		);
		expect(query).not.toHaveBeenCalled();
	});
});
