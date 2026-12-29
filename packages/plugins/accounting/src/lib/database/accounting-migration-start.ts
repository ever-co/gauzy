import { QueryRunner } from 'typeorm';
import { lockMigrations, MigrationDialect, migrationDialect } from '@gauzy/core';

/** The lock the accounting migrations share, so processes starting together run them one at a time. */
export const ACCOUNTING_MIGRATION_LOCK = 'gauzy-accounting:migrations';

/**
 * Starts one of the accounting migrations: takes the set's lock and answers the dialect it runs on.
 *
 * @param queryRunner The migration's query runner.
 * @returns The dialect family of the connection.
 */
export async function startAccountingMigration(queryRunner: QueryRunner): Promise<MigrationDialect> {
	const dialect = migrationDialect(queryRunner);
	await lockMigrations(queryRunner, ACCOUNTING_MIGRATION_LOCK);
	return dialect;
}
