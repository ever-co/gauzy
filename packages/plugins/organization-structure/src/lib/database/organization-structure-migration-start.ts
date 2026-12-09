import { QueryRunner } from 'typeorm';
import { MigrationDialect, lockMigrations, migrationDialect } from '@gauzy/core';

/** The lock every migration of this set takes, so an API and a worker starting together run the set once. */
export const ORGANIZATION_STRUCTURE_MIGRATION_LOCK = 'gauzy-organization-structure:migrations';

/**
 * Opens one migration of this set: on PostgreSQL it waits until no other process runs the set, and it answers the
 * dialect the migration writes its statements for.
 *
 * @param queryRunner The migration's query runner.
 * @returns The dialect of the connection.
 */
export async function startOrganizationStructureMigration(queryRunner: QueryRunner): Promise<MigrationDialect> {
	await lockMigrations(queryRunner, ORGANIZATION_STRUCTURE_MIGRATION_LOCK);
	return migrationDialect(queryRunner);
}
