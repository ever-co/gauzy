import { QueryRunner } from 'typeorm';
import {
	databaseScopedMysqlLockName,
	MigrationDialect,
	quoteIdentifierFor,
	readDatabaseScopedMysqlLockName
} from '@gauzy/core';

/** The lock that serializes this package's migrations across the API and worker processes that start together. */
export const TAX_MIGRATION_LOCK = 'gauzy-tax:migrations';

/** This package's MySQL migration lock for one database, from its full name. */
export function taxMysqlMigrationLockName(database: string): string {
	return databaseScopedMysqlLockName(TAX_MIGRATION_LOCK, database);
}

/** Runs `work` under this package's MySQL migration lock for the database this session uses. */
export async function withTaxMysqlMigrationLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const lockName = await readDatabaseScopedMysqlLockName(queryRunner, TAX_MIGRATION_LOCK);
	await withMysqlNamedLock(queryRunner, lockName, work);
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
