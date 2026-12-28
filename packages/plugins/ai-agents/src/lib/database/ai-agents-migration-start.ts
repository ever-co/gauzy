import { QueryRunner } from 'typeorm';
import { MigrationDialect, lockMigrations, migrationDialect, withDatabaseScopedMysqlLock } from '@gauzy/core';

/** The lock every migration of this set takes, so an API and a worker starting together run the set once. */
export const AI_AGENTS_MIGRATION_LOCK = 'gauzy-ai-agents:migrations';

/**
 * Opens one migration of this set: on PostgreSQL it waits until no other process runs the set, and it answers the
 * dialect the migration writes its statements for.
 *
 * @param queryRunner The migration's query runner.
 * @returns The dialect of the connection.
 */
export async function startAiAgentsMigration(queryRunner: QueryRunner): Promise<MigrationDialect> {
	await lockMigrations(queryRunner, AI_AGENTS_MIGRATION_LOCK);
	return migrationDialect(queryRunner);
}

/**
 * Runs a data step of this set under the set's MySQL named lock for the database the session uses, so two processes
 * that run it at once check and insert one after the other: the set's PostgreSQL lock does nothing on MySQL. Elsewhere
 * the step runs at once, PostgreSQL waiting on the set's lock and SQLite having one writer.
 */
export async function withAiAgentsMysqlLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	await withDatabaseScopedMysqlLock(queryRunner, AI_AGENTS_MIGRATION_LOCK, work);
}
