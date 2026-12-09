/**
 * The console's jobs and errors tables, created on a real SQLite database and spelled for PostgreSQL and MySQL
 * through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import {
	ADMIN_CONSOLE_MIGRATION_LOCK,
	CreateAdminJobsAndErrorsTables1791000029100
} from './1791000029100-CreateAdminJobsAndErrorsTables';

const TABLES = [
	'admin_error_group',
	'admin_error_occurrence',
	'admin_job_control',
	'admin_job_run_request',
	'admin_job_summary',
	'admin_worker_heartbeat'
];

const DDL = /^\s*(CREATE|ALTER|DROP)\b/i;

/** A runner for a dialect this machine has no server for: it records each statement and finds nothing there. */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('CreateAdminJobsAndErrorsTables1791000029100', () => {
	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;

		const schema = async (): Promise<string[]> =>
			(
				await dataSource.query(
					`SELECT type || ' ' || name || ' ' || COALESCE(sql, '') AS entry FROM sqlite_master ORDER BY type, name`
				)
			).map((row: { entry: string }) => row.entry);
		const tableNames = async (): Promise<string[]> =>
			(await dataSource.query(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)).map(
				(row: { name: string }) => row.name
			);
		const columnsOf = async (table: string): Promise<string[]> =>
			(await dataSource.query(`PRAGMA table_xinfo("${table}")`)).map((row: { name: string }) => row.name);
		const run = () => new CreateAdminJobsAndErrorsTables1791000029100();

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-admin-console-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
			);
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: dbPath,
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query('PRAGMA foreign_keys = ON');
			await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
			await dataSource.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner?.release();
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			fs.rmSync(dbPath, { force: true });
		});

		it('creates the six tables beside the existing ones, each with the tenant base columns', async () => {
			await run().up(queryRunner);

			expect(await tableNames()).toEqual(['organization', ...TABLES, 'tenant'].sort());
			for (const table of TABLES) {
				expect(await columnsOf(table)).toEqual(
					expect.arrayContaining(['id', 'tenantId', 'organizationId', 'createdAt', 'updatedAt', 'deletedAt'])
				);
			}
			expect(await columnsOf('admin_job_summary')).toEqual(
				expect.arrayContaining([
					'jobId',
					'jobName',
					'ownerPlugin',
					'scheduleDeclared',
					'lastRunAt',
					'lastStatus',
					'lastDurationMs',
					'nextRunAt',
					'runs14d',
					'failures14d',
					'consecutiveFailures'
				])
			);
			expect(await columnsOf('admin_job_control')).toEqual(
				expect.arrayContaining(['jobId', 'paused', 'scheduleOverride', 'reason', 'changedById', 'version'])
			);
			expect(await columnsOf('admin_job_run_request')).toEqual(
				expect.arrayContaining([
					'jobId',
					'requestedById',
					'status',
					'takenByNode',
					'executionId',
					'idempotencyKey'
				])
			);
			expect(await columnsOf('admin_worker_heartbeat')).toEqual(
				expect.arrayContaining([
					'nodeId',
					'processKind',
					'release',
					'startedAt',
					'lastSeenAt',
					'jobs',
					'queues',
					'plugins'
				])
			);
			expect(await columnsOf('admin_error_group')).toEqual(
				expect.arrayContaining([
					'fingerprint',
					'kind',
					'errorType',
					'message',
					'routeOrJob',
					'status',
					'resolvedInRelease',
					'firstSeenAt',
					'lastSeenAt',
					'count',
					'tenantsAffected',
					'releases'
				])
			);
			expect(await columnsOf('admin_error_occurrence')).toEqual(
				expect.arrayContaining([
					'groupId',
					'occurredAt',
					'traceId',
					'userId',
					'httpStatus',
					'method',
					'path',
					'recordType',
					'recordId',
					'jobExecutionId',
					'deadLetterId',
					'release',
					'stack'
				])
			);
		});

		it('is a no-op when it runs a second time: no DDL, the same schema', async () => {
			await run().up(queryRunner);
			const before = await schema();
			const query = jest.spyOn(queryRunner, 'query');

			await run().up(queryRunner);

			const statements = query.mock.calls.map(([sql]) => String(sql));
			expect(statements.filter((sql) => DDL.test(sql))).toEqual([]);
			expect(await schema()).toEqual(before);
		});

		it('keeps one summary and one control per job, one heartbeat per node and one group per fingerprint', async () => {
			await run().up(queryRunner);
			await dataSource.query(
				`INSERT INTO "admin_job_summary" ("id", "jobId", "jobName") VALUES ('s1', 'outbox-dispatch', 'Outbox dispatch')`
			);
			await dataSource.query(`INSERT INTO "admin_job_control" ("id", "jobId") VALUES ('c1', 'outbox-dispatch')`);
			await dataSource.query(
				`INSERT INTO "admin_worker_heartbeat" ("id", "nodeId", "processKind", "startedAt", "lastSeenAt") VALUES ('h1', 'worker-1', 'WORKER', datetime('now'), datetime('now'))`
			);
			await dataSource.query(
				`INSERT INTO "admin_error_group" ("id", "fingerprint", "kind", "errorType", "message", "firstSeenAt", "lastSeenAt") VALUES ('g1', 'f1', 'HTTP', 'TypeError', 'x', datetime('now'), datetime('now'))`
			);

			await expect(
				dataSource.query(
					`INSERT INTO "admin_job_summary" ("id", "jobId", "jobName") VALUES ('s2', 'outbox-dispatch', 'Outbox dispatch')`
				)
			).rejects.toThrow(/UNIQUE/);
			await expect(
				dataSource.query(`INSERT INTO "admin_job_control" ("id", "jobId") VALUES ('c2', 'outbox-dispatch')`)
			).rejects.toThrow(/UNIQUE/);
			await expect(
				dataSource.query(
					`INSERT INTO "admin_worker_heartbeat" ("id", "nodeId", "processKind", "startedAt", "lastSeenAt") VALUES ('h2', 'worker-1', 'API', datetime('now'), datetime('now'))`
				)
			).rejects.toThrow(/UNIQUE/);
			await expect(
				dataSource.query(
					`INSERT INTO "admin_error_group" ("id", "fingerprint", "kind", "errorType", "message", "firstSeenAt", "lastSeenAt") VALUES ('g2', 'f1', 'JOB', 'Error', 'y', datetime('now'), datetime('now'))`
				)
			).rejects.toThrow(/UNIQUE/);
		});

		it('writes the declared defaults and lets run requests without an idempotency key coexist', async () => {
			await run().up(queryRunner);
			await dataSource.query(
				`INSERT INTO "admin_job_run_request" ("id", "jobId") VALUES ('r1', 'outbox-dispatch')`
			);
			await dataSource.query(
				`INSERT INTO "admin_job_run_request" ("id", "jobId") VALUES ('r2', 'outbox-dispatch')`
			);
			await dataSource.query(
				`INSERT INTO "admin_job_run_request" ("id", "jobId", "idempotencyKey") VALUES ('r3', 'outbox-dispatch', 'k1')`
			);
			await dataSource.query(
				`INSERT INTO "admin_job_control" ("id", "jobId") VALUES ('c1', 'invoice-reminders')`
			);

			await expect(
				dataSource.query(
					`INSERT INTO "admin_job_run_request" ("id", "jobId", "idempotencyKey") VALUES ('r4', 'outbox-dispatch', 'k1')`
				)
			).rejects.toThrow(/UNIQUE/);
			expect(await dataSource.query(`SELECT "status" FROM "admin_job_run_request" ORDER BY "id"`)).toEqual([
				{ status: 'PENDING' },
				{ status: 'PENDING' },
				{ status: 'PENDING' }
			]);
			expect(await dataSource.query(`SELECT "paused", "version" FROM "admin_job_control"`)).toEqual([
				{ paused: 0, version: 1 }
			]);
		});

		it('removes the occurrences with their group, and a tenant takes its rows with it', async () => {
			await run().up(queryRunner);
			await dataSource.query(
				`INSERT INTO "admin_error_group" ("id", "fingerprint", "kind", "errorType", "message", "firstSeenAt", "lastSeenAt") VALUES ('g1', 'f1', 'HTTP', 'TypeError', 'x', datetime('now'), datetime('now'))`
			);
			await dataSource.query(
				`INSERT INTO "admin_error_occurrence" ("id", "groupId", "occurredAt") VALUES ('o1', 'g1', datetime('now'))`
			);
			await dataSource.query(
				`INSERT INTO "admin_error_occurrence" ("id", "groupId", "occurredAt", "tenantId") VALUES ('o2', 'g1', datetime('now'), 'acme')`
			);

			await expect(
				dataSource.query(
					`INSERT INTO "admin_error_occurrence" ("id", "groupId", "occurredAt") VALUES ('o3', 'missing', datetime('now'))`
				)
			).rejects.toThrow(/FOREIGN KEY/);
			await dataSource.query(`DELETE FROM "tenant" WHERE "id" = 'acme'`);
			expect(await dataSource.query(`SELECT "id" FROM "admin_error_occurrence"`)).toEqual([{ id: 'o1' }]);
			await dataSource.query(`DELETE FROM "admin_error_group" WHERE "id" = 'g1'`);
			expect(await dataSource.query(`SELECT "id" FROM "admin_error_occurrence"`)).toEqual([]);
		});

		it('drops only its own tables on the way down, and up again recreates them', async () => {
			await run().up(queryRunner);
			await run().down(queryRunner);

			expect(await tableNames()).toEqual(['organization', 'tenant']);

			await run().up(queryRunner);

			expect(await tableNames()).toEqual(['organization', ...TABLES, 'tenant'].sort());
		});
	});

	describe('on PostgreSQL', () => {
		it('takes the console lock, then creates each table with its key, indexes and foreign keys', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');

			await new CreateAdminJobsAndErrorsTables1791000029100().up(queryRunner);

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			const ddl = statements.filter((sql) => DDL.test(sql));
			expect(ddl.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'))).toHaveLength(6);
			expect(ddl).toContain(
				'ALTER TABLE "admin_error_occurrence" ADD CONSTRAINT "FK_admin_error_occurrence_group" FOREIGN KEY ("groupId") REFERENCES "admin_error_group"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
			);
			expect(ddl).toContain('CREATE UNIQUE INDEX "UQ_admin_job_summary_job" ON "admin_job_summary" ("jobId")');
			expect(ddl).toContain(
				'CREATE INDEX "IDX_admin_error_group_status_last_seen" ON "admin_error_group" ("status", "lastSeenAt")'
			);
			const heartbeat = ddl.find((sql) => sql.includes('TABLE IF NOT EXISTS "admin_worker_heartbeat"'));
			expect(heartbeat).toContain('"jobs" jsonb');
			expect(heartbeat).toContain('"startedAt" TIMESTAMP NOT NULL');
			expect(heartbeat).toContain('CONSTRAINT "PK_admin_worker_heartbeat" PRIMARY KEY ("id")');
			const group = ddl.find((sql) => sql.includes('TABLE IF NOT EXISTS "admin_error_group"'));
			expect(group).toContain(`"status" character varying(16) NOT NULL DEFAULT 'NEW'`);
			expect(group).toContain('"fingerprint" character(64) NOT NULL');
			expect(group).toContain('"count" bigint NOT NULL DEFAULT 0');
			expect(ADMIN_CONSOLE_MIGRATION_LOCK).toBe('gauzy-admin-console:migrations');
		});

		it('drops the occurrences before their groups on the way down', async () => {
			const { queryRunner, statements } = recordingRunner('postgres');

			await new CreateAdminJobsAndErrorsTables1791000029100().down(queryRunner);

			expect(statements.filter((sql) => sql.startsWith('DROP TABLE'))).toEqual([
				'DROP TABLE IF EXISTS "admin_error_occurrence"',
				'DROP TABLE IF EXISTS "admin_error_group"',
				'DROP TABLE IF EXISTS "admin_worker_heartbeat"',
				'DROP TABLE IF EXISTS "admin_job_run_request"',
				'DROP TABLE IF EXISTS "admin_job_control"',
				'DROP TABLE IF EXISTS "admin_job_summary"'
			]);
		});
	});

	describe('on MySQL', () => {
		it('spells the tables for InnoDB, states NULL on nullable columns and quotes reserved names', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await new CreateAdminJobsAndErrorsTables1791000029100().up(queryRunner);

			const ddl = statements.filter((sql) => DDL.test(sql));
			const occurrence = ddl.find((sql) => sql.includes('TABLE IF NOT EXISTS `admin_error_occurrence`'));
			expect(occurrence).toContain('PRIMARY KEY (`id`)) ENGINE=InnoDB');
			expect(occurrence).toContain('`release` varchar(40) NULL');
			expect(occurrence).toContain('`stack` varchar(4096) NULL');
			expect(occurrence).toContain('`groupId` varchar(36) NOT NULL');
			const control = ddl.find((sql) => sql.includes('TABLE IF NOT EXISTS `admin_job_control`'));
			expect(control).toContain('`paused` tinyint NOT NULL DEFAULT 0');
			expect(ddl).toContain(
				'CREATE UNIQUE INDEX `UQ_admin_job_run_request_idempotency_key` ON `admin_job_run_request` (`idempotencyKey`)'
			);
			expect(statements.some((sql) => sql.includes('pg_advisory'))).toBe(false);
		});
	});
});
