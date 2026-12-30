import { QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor, readDatabaseScopedMysqlLockName } from '@gauzy/core';
import { INTEGRATION_HUB_MIGRATION_LOCK } from './integration-hub-migration-start';

/** Seconds a process waits for the MySQL named lock while another one runs a data step of this set. */
const MYSQL_LOCK_WAIT_SECONDS = 120;

const FALSE_LITERALS: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/** The statements of one dialect: its quoting, its positional parameters and its false literal. */
export class SeedStatements {
	constructor(readonly dialect: MigrationDialect) {}

	name(identifier: string): string {
		return quoteIdentifierFor(this.dialect, identifier);
	}

	/** A column of a table alias, both quoted. */
	column(alias: string, identifier: string): string {
		return `${this.name(alias)}.${this.name(identifier)}`;
	}

	parameter(position: number): string {
		if (this.dialect === 'postgres') {
			return `$${position}`;
		}
		return '?';
	}

	parameters(count: number): string {
		const positions = Array.from({ length: count }, (_unused, index) => index + 1);
		return positions.map((position) => this.parameter(position)).join(', ');
	}

	get falseLiteral(): string {
		return FALSE_LITERALS[this.dialect];
	}

	/**
	 * The query of the live tenants for which no live tenant-wide row of a table matches a condition.
	 *
	 * @param table The table whose rows are looked for.
	 * @param condition The condition on the row, on the alias `existing`, with this dialect's parameters.
	 * @returns The query, which answers each tenant's id as `tenantId`.
	 */
	liveTenantsWithout(table: string, condition: string): string {
		const sameTenant = `${this.column('existing', 'tenantId')} = ${this.column('t', 'id')}`;
		const tenantWide = `${this.column('existing', 'organizationId')} IS NULL`;
		const liveRow = `${this.column('existing', 'deletedAt')} IS NULL`;
		const rows = `SELECT 1 FROM ${this.name(table)} ${this.name('existing')} WHERE ${sameTenant} AND ${condition} AND ${tenantWide} AND ${liveRow}`;
		const liveTenant = `${this.column('t', 'deletedAt')} IS NULL`;
		return `SELECT ${this.column('t', 'id')} AS ${this.name('tenantId')} FROM ${this.name('tenant')} ${this.name('t')} WHERE ${liveTenant} AND NOT EXISTS (${rows})`;
	}
}

/**
 * The live tenants for which no live tenant-wide row of a table matches a condition.
 *
 * @param parameters The values of the condition's parameters.
 * @returns Their ids.
 */
export async function liveTenantIdsWithout(
	queryRunner: QueryRunner,
	sql: SeedStatements,
	table: string,
	condition: string,
	parameters: unknown[]
): Promise<string[]> {
	const query = sql.liveTenantsWithout(table, condition);
	const rows: Array<{ tenantId: string }> = await queryRunner.query(query, parameters);
	return rows.map((row) => row.tenantId);
}

/**
 * Runs `work` under a MySQL named lock, so two processes that run a data step at once check and insert one after the
 * other: the set's migration lock is a PostgreSQL advisory lock and does nothing on MySQL. The lock belongs to the
 * session and is released on every exit path.
 */
async function underMysqlNamedLock(queryRunner: QueryRunner, work: () => Promise<void>): Promise<void> {
	const lockName = await readDatabaseScopedMysqlLockName(queryRunner, INTEGRATION_HUB_MIGRATION_LOCK);
	const [row] = await queryRunner.query(`SELECT GET_LOCK(?, ${MYSQL_LOCK_WAIT_SECONDS}) AS \`acquired\``, [lockName]);
	if (Number(row?.acquired) !== 1) {
		throw new Error(`Could not acquire the MySQL migration lock ${lockName}.`);
	}
	try {
		await work();
	} finally {
		await queryRunner.query(`SELECT RELEASE_LOCK(?)`, [lockName]);
	}
}

/**
 * Runs a data step of this set: under the MySQL named lock on MySQL, as it is elsewhere, where the set's lock or the
 * single writer already keeps two processes apart.
 *
 * @param queryRunner The migration's query runner.
 * @param sql The statements of the migration's dialect.
 * @param work The step.
 */
export async function runDataStep(
	queryRunner: QueryRunner,
	sql: SeedStatements,
	work: () => Promise<void>
): Promise<void> {
	if (sql.dialect === 'mysql') {
		await underMysqlNamedLock(queryRunner, work);
		return;
	}
	await work();
}
