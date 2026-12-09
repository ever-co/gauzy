import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	addColumnIfMissing,
	createIndexIfMissing,
	hasColumn,
	hasIndex,
	lockMigrations,
	MigrationColumnType,
	migrationDialect,
	quoteIdentifierFor
} from '@gauzy/core';
import { ADMIN_CONSOLE_MIGRATION_LOCK } from './1791000029100-CreateAdminJobsAndErrorsTables';

const TABLE = 'admin_job_run_request';

/** At most one pending request per job, among the rows not soft-deleted. */
export const ADMIN_JOB_RUN_REQUEST_PENDING_INDEX = 'UQ_admin_job_run_request_pending';

/** MySQL's stand-in for the predicate: the job id while the row is a live pending request, otherwise `NULL`. */
const MYSQL_PENDING_KEY = 'pendingJobKey';

const PENDING = `"status" = 'PENDING' AND "deletedAt" IS NULL`;

const MYSQL_PENDING_KEY_TYPE: MigrationColumnType = {
	postgres: '',
	mysql: "varchar(128) GENERATED ALWAYS AS (IF(`status` = 'PENDING' AND `deletedAt` IS NULL, `jobId`, NULL)) STORED",
	sqlite: ''
};

/**
 * Holds one pending run request per job in the database, so two operators asking for the same run at once cannot
 * both be answered 202: the second insert is refused whatever the two rows' creation instants.
 *
 * On PostgreSQL and SQLite a partial unique index over `jobId` covers the live pending rows. MySQL has no partial
 * index, so a stored generated column holds the job id while the row is a live pending request and `NULL`
 * otherwise, and the unique index covers it: MySQL never compares two `NULL`s in a unique index, which exempts
 * every other row. The table has had no writer before the run request route this index comes with, so no existing
 * row can break it.
 */
export class AddAdminJobRunRequestPendingIndex1791000029190 implements MigrationInterface {
	name = 'AddAdminJobRunRequestPendingIndex1791000029190';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, ADMIN_CONSOLE_MIGRATION_LOCK);
		if (migrationDialect(queryRunner) === 'mysql') {
			await addColumnIfMissing(queryRunner, TABLE, MYSQL_PENDING_KEY, MYSQL_PENDING_KEY_TYPE);
			await createIndexIfMissing(queryRunner, TABLE, {
				name: ADMIN_JOB_RUN_REQUEST_PENDING_INDEX,
				columns: [MYSQL_PENDING_KEY],
				unique: true
			});
			return;
		}
		await createIndexIfMissing(queryRunner, TABLE, {
			name: ADMIN_JOB_RUN_REQUEST_PENDING_INDEX,
			columns: ['jobId'],
			unique: true,
			where: { postgres: PENDING, sqlite: PENDING }
		});
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, ADMIN_CONSOLE_MIGRATION_LOCK);
		const dialect = migrationDialect(queryRunner);
		const index = quoteIdentifierFor(dialect, ADMIN_JOB_RUN_REQUEST_PENDING_INDEX);
		const table = quoteIdentifierFor(dialect, TABLE);
		if (dialect !== 'mysql') {
			await queryRunner.query(`DROP INDEX IF EXISTS ${index}`);
			return;
		}
		if (await hasIndex(queryRunner, TABLE, ADMIN_JOB_RUN_REQUEST_PENDING_INDEX)) {
			await queryRunner.query(`DROP INDEX ${index} ON ${table}`);
		}
		if (await hasColumn(queryRunner, TABLE, MYSQL_PENDING_KEY)) {
			await queryRunner.query(
				`ALTER TABLE ${table} DROP COLUMN ${quoteIdentifierFor(dialect, MYSQL_PENDING_KEY)}`
			);
		}
	}
}
