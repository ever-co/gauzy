import { QueryRunner } from 'typeorm';
import { lockMigrations, MigrationDialect, migrationDialect } from '@gauzy/core';

/** The lock the manufacturing migrations share, so processes starting together run them one at a time. */
export const MANUFACTURING_MIGRATION_LOCK = 'gauzy-manufacturing:migrations';

/**
 * Starts one of the manufacturing migrations: takes the set's lock and answers the dialect it runs on.
 *
 * @param queryRunner The migration's query runner.
 * @returns The dialect family of the connection.
 */
export async function startManufacturingMigration(queryRunner: QueryRunner): Promise<MigrationDialect> {
	const dialect = migrationDialect(queryRunner);
	await lockMigrations(queryRunner, MANUFACTURING_MIGRATION_LOCK);
	return dialect;
}
