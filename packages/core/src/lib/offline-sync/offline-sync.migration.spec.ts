// cspell:ignore nopad
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { AddOfflineSyncTables1791000085920 } from '../database/migrations/1791000085920-AddOfflineSyncTables';

const TENANT = '9a000000-0000-4000-8000-00000000000a';
const OTHER_TENANT = '9a000000-0000-4000-8000-00000000000b';
const ORGANIZATION = '9a000000-0000-4000-8000-0000000000a1';
const TASK = '9a000000-0000-4000-8000-0000000000c1';

/**
 * `AddOfflineSyncTables` run for real on SQLite against minimal tenant and organization tables, and against fake
 * PostgreSQL and MySQL runners for the statements those dialects get.
 */
describe('offline sync tables migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-offline-sync-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = ON');
		for (const table of ['tenant', 'organization']) {
			await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
		}
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?), (?)`, [TENANT, OTHER_TENANT]);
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
			await new AddOfflineSyncTables1791000085920()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const columnsOf = async (table: string) => {
		const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("${table}")`);
		return rows.map((row) => row.name);
	};

	const schema = () => dataSource.query(`SELECT "name", "sql" FROM "sqlite_master" ORDER BY "name"`);

	const insertOperation = (id: string, tenantId: string, clientOperationId: string) =>
		dataSource.query(
			`INSERT INTO "offline_operation" ("id", "tenantId", "organizationId", "clientOperationId", "kind", "ownerType", "ownerId", "deviceId", "sequence", "payload", "capturedAt", "receivedAt") VALUES (?, ?, ?, ?, 'warehouse.pick', 'warehouse_task', ?, 'scanner-7', 1, '{}', '2026-11-20 08:00:00', '2026-11-20 09:00:00')`,
			[id, tenantId, ORGANIZATION, clientOperationId, TASK]
		);

	const insertException = (id: string, operationId: string) =>
		dataSource.query(
			`INSERT INTO "offline_exception" ("id", "tenantId", "organizationId", "operationId", "kind", "ownerType", "ownerId", "reason", "choices") VALUES (?, ?, ?, ?, 'warehouse.pick', 'warehouse_task', ?, 'BIN_EMPTY', '["SHORT_PICK"]')`,
			[id, TENANT, ORGANIZATION, operationId, TASK]
		);

	it('creates the operation log and the exception queue with their columns', async () => {
		await run('up');

		expect(await columnsOf('offline_operation')).toEqual(
			expect.arrayContaining([
				'id',
				'tenantId',
				'organizationId',
				'clientOperationId',
				'kind',
				'ownerType',
				'ownerId',
				'deviceId',
				'sequence',
				'payload',
				'capturedAt',
				'receivedAt',
				'outcome',
				'result',
				'error',
				'idempotencyKeyId'
			])
		);
		expect(await columnsOf('offline_exception')).toEqual(
			expect.arrayContaining([
				'operationId',
				'kind',
				'ownerType',
				'ownerId',
				'reason',
				'detail',
				'choices',
				'status',
				'resolution',
				'resolvedByUserId',
				'resolvedAt'
			])
		);
	});

	it('takes a client operation id once per tenant, and the same id in another tenant', async () => {
		await run('up');
		await insertOperation('operation-1', TENANT, 'scan-0001');

		await expect(insertOperation('operation-2', TENANT, 'scan-0001')).rejects.toThrow(/UNIQUE constraint failed/);
		await expect(insertOperation('operation-3', OTHER_TENANT, 'scan-0001')).resolves.toBeDefined();
	});

	it('keeps one open exception per operation, which goes with its operation', async () => {
		await run('up');
		await insertOperation('operation-1', TENANT, 'scan-0001');
		await insertException('exception-1', 'operation-1');

		await expect(insertException('exception-2', 'operation-1')).rejects.toThrow(/UNIQUE constraint failed/);
		expect(await dataSource.query(`SELECT "status" FROM "offline_exception"`)).toEqual([{ status: 'OPEN' }]);

		await dataSource.query(`DELETE FROM "offline_operation" WHERE "id" = 'operation-1'`);
		expect(await dataSource.query(`SELECT "id" FROM "offline_exception"`)).toEqual([]);
	});

	it('changes nothing when it runs twice, drops both tables on down, and creates them again', async () => {
		await run('up');
		const once = await schema();

		await run('up');
		expect(await schema()).toEqual(once);

		await run('down');
		expect(await columnsOf('offline_operation')).toEqual([]);
		expect(await columnsOf('offline_exception')).toEqual([]);

		await run('up');
		expect(await schema()).toEqual(once);
	});
});

describe('offline sync tables migration on PostgreSQL and MySQL', () => {
	/** A runner that records each statement; every probe answers that the object is there when `present` says so. */
	const runner = (type: 'postgres' | 'mysql', present: boolean, collations: string[] = []) => {
		const queries: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			isTransactionActive: true,
			query: async (sql: string) => {
				queries.push(sql.replace(/\s+/g, ' ').trim());
				if (sql.includes('information_schema.COLLATIONS')) {
					return collations.map((collationName) => ({ collationName }));
				}
				const isProbe = sql.trim().startsWith('SELECT 1');
				if (isProbe && present) {
					return [{ found: 1 }];
				}
				return [];
			}
		} as unknown as QueryRunner;
		return { queries, queryRunner };
	};

	it('creates the PostgreSQL tables, the unique client operation id and the cascading keys, under the lock', async () => {
		const { queries, queryRunner } = runner('postgres', false);

		await new AddOfflineSyncTables1791000085920().up(queryRunner);

		expect(queries[0]).toContain('pg_advisory_xact_lock');
		const operationTable = queries.find((query) =>
			query.startsWith('CREATE TABLE IF NOT EXISTS "offline_operation"')
		);
		expect(operationTable).toContain('"ownerId" uuid NOT NULL');
		expect(operationTable).toContain('"payload" jsonb NOT NULL');
		expect(operationTable).toContain('"clientOperationId" character varying(64) NOT NULL');
		expect(operationTable).toContain('CONSTRAINT "PK_offline_operation" PRIMARY KEY ("id")');
		expect(queries).toContain(
			'CREATE UNIQUE INDEX "UQ_offline_operation_client_operation" ON "offline_operation" ("tenantId", "clientOperationId")'
		);
		expect(queries).toContain(
			'CREATE UNIQUE INDEX "UQ_offline_exception_operation" ON "offline_exception" ("operationId")'
		);
		expect(queries.find((query) => query.includes('"FK_offline_exception_operation"'))).toContain(
			'REFERENCES "offline_operation"("id") ON DELETE CASCADE'
		);
	});

	it('creates the MySQL tables with MySQL types and keys', async () => {
		const { queries, queryRunner } = runner('mysql', false);

		await new AddOfflineSyncTables1791000085920().up(queryRunner);

		const exceptionTable = queries.find((query) =>
			query.startsWith('CREATE TABLE IF NOT EXISTS `offline_exception`')
		);
		expect(exceptionTable).toContain('`operationId` varchar(36) NOT NULL');
		expect(exceptionTable).toContain('`choices` json NOT NULL');
		expect(exceptionTable).toContain("`status` varchar(16) NOT NULL DEFAULT 'OPEN'");
		expect(exceptionTable).toContain('ENGINE=InnoDB');
		expect(queries).toContain(
			'CREATE UNIQUE INDEX `UQ_offline_operation_client_operation` ON `offline_operation` (`tenantId`, `clientOperationId`)'
		);
	});

	it.each([
		['MySQL 8.0.17 and later', ['utf8mb4_0900_bin'], 'utf8mb4_0900_bin'],
		[
			'MariaDB, which also answers to the MySQL name',
			['utf8mb4_nopad_bin', 'utf8mb4_0900_bin'],
			'utf8mb4_nopad_bin'
		],
		['an older server', [], 'utf8mb4_bin']
	])('compares client operation ids and device ids byte for byte on %s', async (_server, collations, collation) => {
		const { queries, queryRunner } = runner('mysql', false, collations);

		await new AddOfflineSyncTables1791000085920().up(queryRunner);

		const operationTable = queries.find((query) =>
			query.startsWith('CREATE TABLE IF NOT EXISTS `offline_operation`')
		);
		expect(operationTable).toContain(
			`\`clientOperationId\` varchar(64) CHARACTER SET utf8mb4 COLLATE ${collation} NOT NULL`
		);
		expect(operationTable).toContain(
			`\`deviceId\` varchar(64) CHARACTER SET utf8mb4 COLLATE ${collation} NOT NULL`
		);
	});

	it('adds no index and no key on a second run, on PostgreSQL and MySQL', async () => {
		for (const type of ['postgres', 'mysql'] as const) {
			const { queries, queryRunner } = runner(type, true);

			await new AddOfflineSyncTables1791000085920().up(queryRunner);

			expect(queries.filter((query) => query.startsWith('CREATE INDEX'))).toEqual([]);
			expect(queries.filter((query) => query.startsWith('CREATE UNIQUE INDEX'))).toEqual([]);
			expect(queries.filter((query) => query.includes('ADD CONSTRAINT'))).toEqual([]);
		}
	});

	it('drops the exception queue before the operation log on down', async () => {
		const postgres = runner('postgres', true);
		await new AddOfflineSyncTables1791000085920().down(postgres.queryRunner);
		expect(postgres.queries.filter((query) => query.startsWith('DROP'))).toEqual([
			'DROP TABLE IF EXISTS "offline_exception"',
			'DROP TABLE IF EXISTS "offline_operation"'
		]);

		const mysql = runner('mysql', true);
		await new AddOfflineSyncTables1791000085920().down(mysql.queryRunner);
		expect(mysql.queries).toEqual([
			'DROP TABLE IF EXISTS `offline_exception`',
			'DROP TABLE IF EXISTS `offline_operation`'
		]);
	});
});
