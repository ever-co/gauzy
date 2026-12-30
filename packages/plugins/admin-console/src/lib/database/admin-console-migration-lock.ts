import { QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName, withDatabaseScopedMysqlLock } from '@gauzy/core';
import { ADMIN_CONSOLE_MIGRATION_LOCK } from './migrations/1791000029100-CreateAdminJobsAndErrorsTables';

/** The console's MySQL migration lock for one database, from its full name. */
export function adminConsoleMysqlLockName(database: string): string {
	return databaseScopedMysqlLockName(ADMIN_CONSOLE_MIGRATION_LOCK, database);
}

/**
 * Runs `work` under the console's MySQL migration lock for the database this session uses, so two processes that
 * run the same data step on one database run its reads and its inserts one after the other. Elsewhere `work` runs at
 * once: PostgreSQL serializes through `lockMigrations`, and SQLite has one writer.
 */
export async function withAdminConsoleMysqlLock<T>(queryRunner: QueryRunner, work: () => Promise<T>): Promise<T> {
	return withDatabaseScopedMysqlLock(queryRunner, ADMIN_CONSOLE_MIGRATION_LOCK, work);
}
