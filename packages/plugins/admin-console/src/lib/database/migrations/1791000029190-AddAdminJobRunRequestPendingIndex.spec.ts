/**
 * One pending run request per job, held by the database: on a real SQLite database, and spelled for MySQL and
 * PostgreSQL through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { CreateAdminJobsAndErrorsTables1791000029100 } from './1791000029100-CreateAdminJobsAndErrorsTables';
import { AddAdminJobRunRequestPendingIndex1791000029190 } from './1791000029190-AddAdminJobRunRequestPendingIndex';

const OUTBOX = 'outbox-dispatch';
const INVOICES = 'invoice-reminders';

describe('AddAdminJobRunRequestPendingIndex1791000029190', () => {
	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;
		let sequence = 0;

		const request = async (jobId: string, status: string) => {
			sequence += 1;
			await dataSource.query(`INSERT INTO "admin_job_run_request" ("id", "jobId", "status") VALUES (?, ?, ?)`, [
				`request-${sequence}`,
				jobId,
				status
			]);
		};

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-admin-run-requests-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
			);
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: dbPath,
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
			await dataSource.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
			queryRunner = dataSource.createQueryRunner();
			await new CreateAdminJobsAndErrorsTables1791000029100().up(queryRunner);
			await new AddAdminJobRunRequestPendingIndex1791000029190().up(queryRunner);
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
			fs.rmSync(dbPath, { force: true });
		});

		it('refuses a second pending request of the same job', async () => {
			await request(OUTBOX, 'PENDING');

			await expect(request(OUTBOX, 'PENDING')).rejects.toThrow(/UNIQUE constraint failed/);
		});

		it("accepts a pending request beside the job's taken, done and refused ones, and another job's", async () => {
			await request(OUTBOX, 'TAKEN');
			await request(OUTBOX, 'DONE');
			await request(OUTBOX, 'REFUSED');
			await request(OUTBOX, 'PENDING');
			await request(INVOICES, 'PENDING');

			const rows = await dataSource.query(`SELECT COUNT(*) AS "count" FROM "admin_job_run_request"`);
			expect(Number(rows[0].count)).toBe(5);
		});

		it('changes nothing when it runs again, and lets two pending requests in again once reverted', async () => {
			const migration = new AddAdminJobRunRequestPendingIndex1791000029190();
			await migration.up(queryRunner);

			await migration.down(queryRunner);
			await request(OUTBOX, 'PENDING');

			await expect(request(OUTBOX, 'PENDING')).resolves.toBeUndefined();
		});
	});

	/** A runner for a dialect this machine has no server for: it records each statement and finds nothing there. */
	function recordingRunner(type: 'postgres' | 'mysql') {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			query: async (sql: string) => {
				statements.push(sql);
				return [];
			}
		} as unknown as QueryRunner;
		return { queryRunner, statements };
	}

	it('creates a partial unique index over the live pending rows on PostgreSQL', async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await new AddAdminJobRunRequestPendingIndex1791000029190().up(queryRunner);

		expect(statements).toContain(
			`CREATE UNIQUE INDEX "UQ_admin_job_run_request_pending" ON "admin_job_run_request" ("jobId") WHERE "status" = 'PENDING' AND "deletedAt" IS NULL`
		);
	});

	it('covers a generated key on MySQL, which is the job id only while the row is a live pending request', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new AddAdminJobRunRequestPendingIndex1791000029190().up(queryRunner);

		expect(statements).toContain(
			"ALTER TABLE `admin_job_run_request` ADD COLUMN `pendingJobKey` varchar(128) GENERATED ALWAYS AS (IF(`status` = 'PENDING' AND `deletedAt` IS NULL, `jobId`, NULL)) STORED"
		);
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `UQ_admin_job_run_request_pending` ON `admin_job_run_request` (`pendingJobKey`)'
		);
	});
});
