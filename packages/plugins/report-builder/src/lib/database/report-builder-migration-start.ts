import { QueryRunner } from 'typeorm';
import { lockMigrations, MigrationDialect, migrationDialect } from '@gauzy/core';

/** The lock the report builder's migrations share, so processes starting together run them one at a time. */
export const REPORT_BUILDER_MIGRATION_LOCK = 'gauzy-report-builder:migrations';

/**
 * Starts one of the report builder's migrations: takes the set's lock and answers the dialect it runs on.
 *
 * @param queryRunner The migration's query runner.
 * @returns The dialect family of the connection.
 */
export async function startReportBuilderMigration(queryRunner: QueryRunner): Promise<MigrationDialect> {
	const dialect = migrationDialect(queryRunner);
	await lockMigrations(queryRunner, REPORT_BUILDER_MIGRATION_LOCK);
	return dialect;
}

/**
 * Runs `work` while holding a MySQL named lock (`GET_LOCK`), so that two processes running the same migration at
 * once run it one after the other: the set's lock is PostgreSQL's only. The lock is session-level and released in
 * `finally`.
 *
 * @param queryRunner The migration's query runner, on MySQL.
 * @param lockName The name of the lock.
 * @param work What runs under the lock.
 */
export async function withMysqlNamedLock(
	queryRunner: QueryRunner,
	lockName: string,
	work: () => Promise<void>
): Promise<void> {
	const [row] = await queryRunner.query('SELECT GET_LOCK(?, 120) AS `acquired`', [lockName]);
	if (Number(row?.acquired) !== 1) {
		throw new Error(`Could not acquire the MySQL migration lock ${lockName}.`);
	}
	try {
		await work();
	} finally {
		await queryRunner.query('SELECT RELEASE_LOCK(?)', [lockName]);
	}
}

/**
 * The positional parameter at `position` (from 1), as the dialect writes it.
 *
 * @param dialect The dialect family.
 * @param position The parameter's position, from 1.
 * @returns `$<position>` on PostgreSQL, `?` elsewhere.
 */
export function parameterFor(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}

/**
 * The positional parameters from `start` (from 1), one per value, as the dialect writes them.
 *
 * @param dialect The dialect family.
 * @param count How many parameters.
 * @param start The position of the first one.
 * @returns The parameters, joined by commas.
 */
export function parameterListFor(dialect: MigrationDialect, count: number, start = 1): string {
	return Array.from({ length: count }, (_value, index) => parameterFor(dialect, start + index)).join(', ');
}
