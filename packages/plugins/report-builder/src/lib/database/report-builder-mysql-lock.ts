import { createHash } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { migrationDialect, withMysqlNamedLock } from '@gauzy/core';
import { REPORT_BUILDER_MIGRATION_LOCK } from './report-builder-migration-start';

/**
 * The start of the report builder's MySQL lock for its data steps. Named locks are server-wide, so the name goes on
 * with a digest of the database's full name (MySQL refuses lock names over 64 characters): two databases on one
 * server never wait for each other, as on PostgreSQL, where advisory locks belong to one database.
 */
const MYSQL_LOCK_PREFIX = `${REPORT_BUILDER_MIGRATION_LOCK}:`;

/** Hex characters of the SHA-256 kept after the prefix: 63 characters in all. */
const MYSQL_LOCK_DIGEST_LENGTH = 31;

/**
 * The report builder's MySQL lock for one database.
 *
 * @param database The database's full name, as `DATABASE()` answers it.
 * @returns The lock's name, under 64 characters.
 */
export function reportBuilderMysqlLockName(database: string): string {
	const digest = createHash('sha256').update(database).digest('hex');
	const shortDigest = digest.slice(0, MYSQL_LOCK_DIGEST_LENGTH);
	return `${MYSQL_LOCK_PREFIX}${shortDigest}`;
}

/**
 * Runs `work` under the report builder's MySQL lock for the database this session uses, so two processes that run
 * one data step on one database run its reads and its inserts one after the other. Elsewhere `work` runs at once:
 * PostgreSQL serializes through the set's advisory lock, and SQLite has one writer.
 *
 * @param queryRunner The migration's query runner.
 * @param work What runs under the lock.
 * @returns What `work` answers.
 */
export async function withReportBuilderMysqlLock<T>(queryRunner: QueryRunner, work: () => Promise<T>): Promise<T> {
	if (migrationDialect(queryRunner) !== 'mysql') {
		return work();
	}
	const [row] = await queryRunner.query('SELECT DATABASE() AS `database`');
	const database = String(row?.database ?? '');
	return withMysqlNamedLock(queryRunner, reportBuilderMysqlLockName(database), work);
}
