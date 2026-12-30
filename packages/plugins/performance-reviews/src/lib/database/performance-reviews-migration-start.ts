import { QueryRunner } from 'typeorm';
import { MigrationDialect, lockMigrations, migrationDialect } from '@gauzy/core';

/** The lock every migration of this set takes, so an API and a worker starting together run the set once. */
export const PERFORMANCE_REVIEWS_MIGRATION_LOCK = 'gauzy-performance-reviews:migrations';

/**
 * Opens one migration of this set: on PostgreSQL it waits until no other process runs the set, and it answers the
 * dialect the migration writes its statements for.
 *
 * @param queryRunner The migration's query runner.
 * @returns The dialect of the connection.
 */
export async function startPerformanceReviewsMigration(queryRunner: QueryRunner): Promise<MigrationDialect> {
	await lockMigrations(queryRunner, PERFORMANCE_REVIEWS_MIGRATION_LOCK);
	return migrationDialect(queryRunner);
}
