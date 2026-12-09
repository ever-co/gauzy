import { createHash } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { MigrationDialect, lockMigrations, migrationDialect, withMysqlNamedLock } from '@gauzy/core';

/** The lock every migration of this set takes, so an API and a worker starting together run the set once. */
export const ADVANCED_ACCESS_MIGRATION_LOCK = 'gauzy-advanced-access:migrations';

/** Hex characters of the SHA-256 of the database name kept after the prefix: 63 characters in all. */
const MYSQL_LOCK_DIGEST_LENGTH = 30;

/**
 * Opens one migration of this set: on PostgreSQL it waits until no other process runs the set, and it answers the
 * dialect the migration writes its statements for.
 *
 * @param queryRunner The migration's query runner.
 * @returns The dialect of the connection.
 */
export async function startAdvancedAccessMigration(queryRunner: QueryRunner): Promise<MigrationDialect> {
	await lockMigrations(queryRunner, ADVANCED_ACCESS_MIGRATION_LOCK);
	return migrationDialect(queryRunner);
}

/**
 * The set's MySQL named lock for one database. Named locks are server-wide, so the name goes on with a digest of the
 * database's full name (MySQL refuses lock names over 64 characters): two databases on one server never wait for
 * each other, as on PostgreSQL, where advisory locks belong to one database.
 */
export function advancedAccessMysqlLockName(database: string): string {
	const digest = createHash('sha256').update(database).digest('hex');
	const shortDigest = digest.slice(0, MYSQL_LOCK_DIGEST_LENGTH);
	return `${ADVANCED_ACCESS_MIGRATION_LOCK}:${shortDigest}`;
}

/**
 * Runs a data step of this set under the set's MySQL named lock for the database the session uses, so two processes
 * that run it at once check and insert one after the other: the set's PostgreSQL lock does nothing on MySQL. Elsewhere
 * the step runs at once, PostgreSQL waiting on the set's lock and SQLite having one writer.
 */
export async function withAdvancedAccessMysqlLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const isMysql = migrationDialect(queryRunner) === 'mysql';
	if (!isMysql) {
		await work();
		return;
	}
	const [row] = await queryRunner.query('SELECT DATABASE() AS `database`');
	const database = String(row?.database ?? '');
	await withMysqlNamedLock(queryRunner, advancedAccessMysqlLockName(database), work);
}
