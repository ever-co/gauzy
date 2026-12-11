import { MigrationInterface, QueryRunner } from 'typeorm';
import { randomUUID } from 'node:crypto';
import * as chalk from 'chalk';
import {
	lockMigrations,
	MigrationDialect,
	migrationDialect,
	quoteIdentifierFor,
	readDatabaseScopedMysqlLockName
} from '@gauzy/core';

/** The code the fulfilment routes start reading, as text: a data step keeps the value it shipped with. */
const FULFILLMENT_FEATURE_CODE = 'FEATURE_FULFILLMENT';

/**
 * The tables whose rows mean a tenant uses fulfilment. A fulfilment line and a variant attachment are deleted with
 * the fulfilment or the profile they belong to, so their parents are enough.
 */
const FULFILLMENT_TABLES: readonly string[] = ['fulfillment', 'shipping_option', 'shipping_profile'];

/** The lock the step runs under on PostgreSQL and MySQL, where the API and the worker may migrate at once. */
const FULFILLMENT_MIGRATIONS_LOCK = 'gauzy-fulfillment:migrations';

/** How long a MySQL run waits for another process to finish the step before it refuses to start, in seconds. */
const MYSQL_LOCK_TIMEOUT_SECONDS = 120;

/** The statements of the step: the three dialects differ only in how a name is quoted and a parameter is written. */
interface IFulfillmentToggleStatements {
	findFeature: string;
	enableStoredToggles: string;
	tenantsWithDataWithoutToggle: string;
	liveTenantsWithoutToggle: string;
	insertEnabledToggle: string;
}

/**
 * Switches `FEATURE_FULFILLMENT` on for every tenant before the fulfilment routes start reading it, so no existing
 * tenant loses a route it answers today.
 *
 * Until now no fulfilment route read the code, so a tenant whose toggle was off or missing kept every route. Every
 * live toggle of the code, tenant-wide and per organization, is switched on, whether the tenant holds fulfilment
 * data or not.
 *
 * A tenant that holds fulfilments, shipping options or shipping profiles gets an enabled tenant-wide toggle when it
 * has none; soft-deleted rows count, because the recover routes bring them back. Every other live tenant without a
 * tenant-wide toggle gets an enabled one too: the guard reads a missing row as off, so without it that tenant would
 * lose the routes, while Settings > Features would show the feature on.
 *
 * Running it again changes nothing: every toggle it would switch is on and every row it would write exists.
 */
export class EnableFulfillmentForActiveTenants1791000021150 implements MigrationInterface {
	name = 'EnableFulfillmentForActiveTenants1791000021150';

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		switch (migrationDialect(queryRunner)) {
			case 'sqlite':
				await this.sqliteUpQueryRunner(queryRunner);
				break;
			case 'postgres':
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case 'mysql':
				await this.mysqlUpQueryRunner(queryRunner);
				break;
		}
	}

	/**
	 * Down Migration
	 *
	 * Changes nothing. A toggle switched on or written here cannot be told apart from one an administrator switched
	 * on or a new tenant was given, and switching it off or removing it would refuse the fulfilment routes to a
	 * tenant that answers them today.
	 */
	public async down(): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
	}

	/**
	 * PostgresDB Up Migration: the API and the worker may migrate at once, so the set's lock is taken first.
	 *
	 * @param queryRunner
	 */
	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, FULFILLMENT_MIGRATIONS_LOCK);
		await enableFulfillmentFeature(queryRunner, 'postgres');
	}

	/**
	 * SqliteDB and BetterSQlite3DB Up Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await enableFulfillmentFeature(queryRunner, 'sqlite');
	}

	/**
	 * MySQL Up Migration: under a named lock, so a second process starting at the same time reads the toggles the
	 * first one wrote instead of writing a second tenant-wide toggle for the same tenant.
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		const lockName = await readDatabaseScopedMysqlLockName(queryRunner, FULFILLMENT_MIGRATIONS_LOCK);
		await withMysqlNamedLock(queryRunner, lockName, () => enableFulfillmentFeature(queryRunner, 'mysql'));
	}
}

/**
 * Runs `work` while holding a MySQL named lock (`GET_LOCK`). The lock belongs to the session, so it is released in
 * `finally`, also when the work fails.
 */
async function withMysqlNamedLock(
	queryRunner: QueryRunner,
	lockName: string,
	work: () => Promise<void>
): Promise<void> {
	const [row] = await queryRunner.query('SELECT GET_LOCK(?, ?) AS `acquired`', [
		lockName,
		MYSQL_LOCK_TIMEOUT_SECONDS
	]);
	const isAcquired = Number(row?.acquired) === 1;
	if (!isAcquired) {
		throw new Error(
			`Could not acquire the MySQL migration lock ${lockName} within ${MYSQL_LOCK_TIMEOUT_SECONDS} seconds: ` +
				'another process is still running the fulfilment migrations. Start this process again once it has finished.'
		);
	}
	try {
		await work();
	} finally {
		await queryRunner.query('SELECT RELEASE_LOCK(?)', [lockName]);
	}
}

async function enableFulfillmentFeature(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const statements = fulfillmentToggleStatements(dialect);
	const features: Array<{ id: string }> = await queryRunner.query(statements.findFeature, [FULFILLMENT_FEATURE_CODE]);

	for (const feature of features) {
		await queryRunner.query(statements.enableStoredToggles, [feature.id]);
		await addTenantToggles(
			queryRunner,
			statements.tenantsWithDataWithoutToggle,
			statements.insertEnabledToggle,
			feature.id
		);
		// Every tenant with fulfilment data now has a live tenant-wide toggle; every other live tenant gets one too.
		await addTenantToggles(
			queryRunner,
			statements.liveTenantsWithoutToggle,
			statements.insertEnabledToggle,
			feature.id
		);
	}
}

/** Writes a tenant-wide toggle, with the state the insert states, for each tenant the selection returns. */
async function addTenantToggles(
	queryRunner: QueryRunner,
	selectTenants: string,
	insertToggle: string,
	featureId: string
): Promise<void> {
	const tenants: Array<{ id: string }> = await queryRunner.query(selectTenants, [featureId]);

	for (const tenant of tenants) {
		await queryRunner.query(insertToggle, [randomUUID(), tenant.id, featureId]);
	}
}

function fulfillmentToggleStatements(dialect: MigrationDialect): IFulfillmentToggleStatements {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const parameter = (position: number) => parameterFor(dialect, position);
	const tenantsWithData = FULFILLMENT_TABLES.map((table) => `SELECT ${q('tenantId')} FROM ${q(table)}`).join(
		' UNION '
	);
	const tenantId = `${q('tenant')}.${q('id')}`;
	const liveTenantWideToggle =
		`SELECT 1 FROM ${q('feature_organization')} ${q('toggle')} ` +
		`WHERE ${q('toggle')}.${q('featureId')} = ${parameter(1)} ` +
		`AND ${q('toggle')}.${q('tenantId')} = ${tenantId} ` +
		`AND ${q('toggle')}.${q('organizationId')} IS NULL ` +
		`AND ${q('toggle')}.${q('deletedAt')} IS NULL`;
	const insertToggle =
		`INSERT INTO ${q('feature_organization')} (${q('id')}, ${q('tenantId')}, ${q('featureId')}, ${q('isEnabled')}) ` +
		`VALUES (${parameter(1)}, ${parameter(2)}, ${parameter(3)},`;

	return {
		findFeature: `SELECT ${q('id')} FROM ${q('feature')} WHERE ${q('code')} = ${parameter(1)} AND ${q('deletedAt')} IS NULL`,
		enableStoredToggles:
			`UPDATE ${q('feature_organization')} SET ${q('isEnabled')} = TRUE, ${q('updatedAt')} = CURRENT_TIMESTAMP ` +
			`WHERE ${q('featureId')} = ${parameter(1)} AND ${q('isEnabled')} = FALSE AND ${q('deletedAt')} IS NULL`,
		tenantsWithDataWithoutToggle:
			`SELECT ${tenantId} FROM ${q('tenant')} ` +
			`WHERE ${tenantId} IN (${tenantsWithData}) AND NOT EXISTS (${liveTenantWideToggle})`,
		liveTenantsWithoutToggle:
			`SELECT ${tenantId} FROM ${q('tenant')} ` +
			`WHERE ${q('tenant')}.${q('deletedAt')} IS NULL AND NOT EXISTS (${liveTenantWideToggle})`,
		insertEnabledToggle: `${insertToggle} TRUE)`
	};
}

function parameterFor(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}
