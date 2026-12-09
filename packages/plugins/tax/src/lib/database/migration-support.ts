import { createHash } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor } from '@gauzy/core';

/** The lock that serializes this package's migrations across the API and worker processes that start together. */
export const TAX_MIGRATION_LOCK = 'gauzy-tax:migrations';

/**
 * The start of this package's MySQL migration lock. Named locks are server-wide, so the name goes on with a digest
 * of the database's full name (MySQL refuses lock names over 64 characters): two databases on one server never wait
 * for each other, as on PostgreSQL, where advisory locks belong to one database.
 */
const TAX_MYSQL_MIGRATION_LOCK_PREFIX = `${TAX_MIGRATION_LOCK}:`;

/** Hex characters of the SHA-256 kept after the prefix: 61 characters in all. */
const TAX_MYSQL_MIGRATION_LOCK_DIGEST_LENGTH = 40;

/** This package's MySQL migration lock for one database, from its full name. */
export function taxMysqlMigrationLockName(database: string): string {
	const digest = createHash('sha256').update(database).digest('hex');
	const shortDigest = digest.slice(0, TAX_MYSQL_MIGRATION_LOCK_DIGEST_LENGTH);
	return `${TAX_MYSQL_MIGRATION_LOCK_PREFIX}${shortDigest}`;
}

/** Runs `work` under this package's MySQL migration lock for the database this session uses. */
export async function withTaxMysqlMigrationLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const [row] = await queryRunner.query('SELECT DATABASE() AS `database`');
	const database = String(row?.database ?? '');
	await withMysqlNamedLock(queryRunner, taxMysqlMigrationLockName(database), work);
}

/**
 * Runs `work` while holding a MySQL named lock (`GET_LOCK`), so that two processes running the same migration
 * concurrently run its reads and inserts one after the other. The lock is session-level and released in `finally`.
 */
async function withMysqlNamedLock(
	queryRunner: QueryRunner,
	lockName: string,
	work: () => Promise<void>
): Promise<void> {
	const [row] = await queryRunner.query(`SELECT GET_LOCK(?, 120) AS \`acquired\``, [lockName]);
	if (Number(row?.acquired) !== 1) {
		throw new Error(`Could not acquire the MySQL migration lock ${lockName}.`);
	}
	try {
		await work();
	} finally {
		await queryRunner.query(`SELECT RELEASE_LOCK(?)`, [lockName]);
	}
}

export function quoter(dialect: MigrationDialect): (name: string) => string {
	return (name: string) => quoteIdentifierFor(dialect, name);
}

export function placeholder(dialect: MigrationDialect, index: number): string {
	if (dialect === 'postgres') {
		return `$${index}`;
	}
	return '?';
}
