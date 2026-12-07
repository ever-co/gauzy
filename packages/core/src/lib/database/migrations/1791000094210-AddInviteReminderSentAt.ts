import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	addColumnIfMissing,
	hasColumn,
	lockMigrations,
	migrationDialect,
	MigrationColumnType,
	quoteIdentifierFor
} from '../migration-helpers';

const TABLE = 'invite';
const COLUMN = 'reminderSentAt';

const TIMESTAMP: MigrationColumnType = {
	postgres: 'TIMESTAMP',
	mysql: 'datetime NULL',
	sqlite: 'datetime'
};

/** The PostgreSQL lock shared by the core migrations written on the migration helpers. */
const LOCK_KEY = 'gauzy-core:migrations';

/**
 * Adds `invite.reminderSentAt` (nullable, no default): when the reminder of an invitation was sent, at the half of
 * its life, so that it is sent once.
 *
 * Purely additive: no existing column, index or row is changed, and nothing is backfilled. The column is looked for
 * first, so running `up` again issues no DDL. `down` drops the column, and nothing else.
 */
export class AddInviteReminderSentAt1791000094210 implements MigrationInterface {
	name = 'AddInviteReminderSentAt1791000094210';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		const tableExists = await queryRunner.hasTable(TABLE);
		if (!tableExists) {
			return;
		}
		await addColumnIfMissing(queryRunner, TABLE, COLUMN, TIMESTAMP);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		const columnExists = await hasColumn(queryRunner, TABLE, COLUMN);
		if (!columnExists) {
			return;
		}
		const dialect = migrationDialect(queryRunner);
		const tableName = quoteIdentifierFor(dialect, TABLE);
		const columnName = quoteIdentifierFor(dialect, COLUMN);
		await queryRunner.query(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
	}
}
