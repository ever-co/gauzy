import { QueryRunner } from 'typeorm';
import { lockMigrations, MigrationDialect, migrationDialect } from '@gauzy/core';

/** The lock the project costing migrations share, so processes starting together run them one at a time. */
export const PROJECT_COSTING_MIGRATION_LOCK = 'gauzy-project-costing:migrations';

/**
 * Starts one of the project costing migrations: takes the set's lock and answers the dialect it runs on.
 *
 * @param queryRunner The migration's query runner.
 * @returns The dialect family of the connection.
 */
export async function startProjectCostingMigration(queryRunner: QueryRunner): Promise<MigrationDialect> {
	const dialect = migrationDialect(queryRunner);
	await lockMigrations(queryRunner, PROJECT_COSTING_MIGRATION_LOCK);
	return dialect;
}
