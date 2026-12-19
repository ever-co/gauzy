import { QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor, readDatabaseScopedMysqlLockName } from '@gauzy/core';

/** The lock the pricing data steps take, where the API and the worker migrate at once. */
export const PRICING_MIGRATIONS_LOCK = 'gauzy-pricing:migrations';

/** How long a process waits for another one holding the MySQL lock, in seconds. */
const MYSQL_LOCK_WAIT_SECONDS = 120;

/**
 * Runs `work` under the MySQL named lock of the pricing data steps.
 *
 * `lockMigrations` locks PostgreSQL only, so on MySQL two processes starting together could both find a tenant
 * without a toggle, or a catalogue without the row, and both write one. The lock belongs to the session and is
 * released whether `work` succeeds or fails.
 */
export async function withMysqlMigrationLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const lockName = await readDatabaseScopedMysqlLockName(queryRunner, PRICING_MIGRATIONS_LOCK);
	const [row] = await queryRunner.query('SELECT GET_LOCK(?, ?) AS `acquired`', [lockName, MYSQL_LOCK_WAIT_SECONDS]);
	if (Number(row?.acquired) !== 1) {
		throw new Error(
			`PRICING_MIGRATIONS_LOCKED: the MySQL lock ${lockName} was not acquired within ${MYSQL_LOCK_WAIT_SECONDS} seconds.`
		);
	}
	try {
		await work();
	} finally {
		await queryRunner.query('SELECT RELEASE_LOCK(?)', [lockName]);
	}
}

/**
 * @param dialect The dialect the statement runs on.
 * @returns A function that quotes a table or column name for that dialect.
 */
export function quoterFor(dialect: MigrationDialect): (name: string) => string {
	return (name: string) => quoteIdentifierFor(dialect, name);
}

/**
 * @param dialect The dialect the statement runs on.
 * @param position The parameter's position, from 1.
 * @returns The positional parameter as the dialect writes it.
 */
export function parameterAt(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}
