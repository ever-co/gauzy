import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	lockMigrations,
	MigrationDialect,
	migrationDialect,
	quoteIdentifierFor,
	sqliteTenantOrganizationForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '../migration-helpers';

const TABLE = 'employee_notification_receipt';

const LOCK_KEY = 'gauzy-core:employee-notification-receipt';

/** The receipt's own columns on each dialect, as TypeORM creates them for the entity. */
const RECEIPT_COLUMNS: Readonly<Record<MigrationDialect, string>> = {
	postgres: '"claimedAt" TIMESTAMP NOT NULL, "filedAt" TIMESTAMP',
	mysql: '`claimedAt` datetime NOT NULL, `filedAt` datetime NULL',
	sqlite: '"claimedAt" datetime NOT NULL, "filedAt" datetime'
};

/** `CREATE TABLE` on the dialect: SQLite states the primary key in the base columns and its foreign keys inline. */
function createTableStatement(dialect: MigrationDialect): string {
	const table = quoteIdentifierFor(dialect, TABLE);
	const columns = `${tenantOrganizationBaseColumns(dialect)}, ${RECEIPT_COLUMNS[dialect]}`;
	if (dialect === 'sqlite') {
		return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, ${sqliteTenantOrganizationForeignKeys(TABLE)})`;
	}
	if (dialect === 'mysql') {
		return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`;
	}
	return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, CONSTRAINT "PK_${TABLE}_id" PRIMARY KEY ("id"))`;
}

/**
 * Creates `employee_notification_receipt`: one row per notice a dedupe key sent to one employee through the core
 * notification dispatcher. Its id is the one the key gives the recipient's notification, so the primary key lets one
 * claim through whatever the processes that send the notice at once, and the row stays when the notification is
 * deleted, so the key never sends the notice again. It records when the claim was taken and when the notification was
 * filed, so a claim a stopped process left unfiled is filed later.
 *
 * Safe on a live database: one new, empty table with the tenant and organization indexes and foreign keys of every
 * tenant-scoped table; no existing table, column or row is changed. Every statement is guarded, so running `up` twice
 * is harmless, and the migration lock of the shared helpers makes two processes that boot at the same time against
 * one Postgres database run it one after the other.
 *
 * `down` drops the table (its indexes and foreign keys go with it).
 */
export class CreateEmployeeNotificationReceiptTable1791000032320 implements MigrationInterface {
	name = 'CreateEmployeeNotificationReceiptTable1791000032320';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);
		await queryRunner.query(createTableStatement(dialect));
		for (const index of tenantOrganizationBaseIndexes(TABLE)) {
			await createIndexIfMissing(queryRunner, TABLE, index);
		}
		for (const foreignKey of tenantOrganizationForeignKeys(TABLE)) {
			await addForeignKeyIfMissing(queryRunner, TABLE, foreignKey);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		await dropTableIfExists(queryRunner, TABLE);
	}
}
