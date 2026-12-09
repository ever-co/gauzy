import { createHash } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { migrationDialect, withMysqlNamedLock } from '@gauzy/core';
import { ADMIN_CONSOLE_MIGRATION_LOCK } from './migrations/1791000029100-CreateAdminJobsAndErrorsTables';

/**
 * The start of the console's MySQL migration lock. Named locks are server-wide, so the name goes on with a digest of
 * the database's full name (MySQL refuses lock names over 64 characters): two databases on one server never wait for
 * each other, as on PostgreSQL, where advisory locks belong to one database.
 */
const MYSQL_LOCK_PREFIX = `${ADMIN_CONSOLE_MIGRATION_LOCK}:`;

/** Hex characters of the SHA-256 kept after the prefix: 63 characters in all. */
const MYSQL_LOCK_DIGEST_LENGTH = 32;

/** The console's MySQL migration lock for one database, from its full name. */
export function adminConsoleMysqlLockName(database: string): string {
	const digest = createHash('sha256').update(database).digest('hex');
	const shortDigest = digest.slice(0, MYSQL_LOCK_DIGEST_LENGTH);
	return `${MYSQL_LOCK_PREFIX}${shortDigest}`;
}

/**
 * Runs `work` under the console's MySQL migration lock for the database this session uses, so two processes that
 * run the same data step on one database run its reads and its inserts one after the other. Elsewhere `work` runs at
 * once: PostgreSQL serializes through `lockMigrations`, and SQLite has one writer.
 */
export async function withAdminConsoleMysqlLock<T>(queryRunner: QueryRunner, work: () => Promise<T>): Promise<T> {
	if (migrationDialect(queryRunner) !== 'mysql') {
		return work();
	}
	const [row] = await queryRunner.query('SELECT DATABASE() AS `database`');
	const database = String(row?.database ?? '');
	return withMysqlNamedLock(queryRunner, adminConsoleMysqlLockName(database), work);
}
