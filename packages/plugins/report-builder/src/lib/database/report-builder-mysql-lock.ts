import { QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName, withDatabaseScopedMysqlLock } from '@gauzy/core';
import { REPORT_BUILDER_MIGRATION_LOCK } from './report-builder-migration-start';

/**
 * The report builder's MySQL lock for one database.
 *
 * @param database The database's full name, as `DATABASE()` answers it.
 * @returns The lock's name, under 64 characters.
 */
export function reportBuilderMysqlLockName(database: string): string {
	return databaseScopedMysqlLockName(REPORT_BUILDER_MIGRATION_LOCK, database);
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
	return withDatabaseScopedMysqlLock(queryRunner, REPORT_BUILDER_MIGRATION_LOCK, work);
}
