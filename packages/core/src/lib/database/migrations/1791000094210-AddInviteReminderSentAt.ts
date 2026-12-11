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

const TIMESTAMP: MigrationColumnType = {
	postgres: 'TIMESTAMP',
	mysql: 'datetime NULL',
	sqlite: 'datetime'
};

const TEXT: MigrationColumnType = {
	postgres: 'character varying',
	mysql: 'varchar(255) NULL',
	sqlite: 'varchar'
};

/** The columns this migration adds, in the order it adds them. */
const COLUMNS: Array<[string, MigrationColumnType]> = [
	['reminderSentAt', TIMESTAMP],
	['reminderClaimedAt', TIMESTAMP],
	['inviteType', TEXT]
];

/** The PostgreSQL lock shared by the core migrations written on the migration helpers. */
const LOCK_KEY = 'gauzy-core:migrations';

/**
 * Adds to `invite`, nullable with no default: `reminderSentAt`, when the reminder of an invitation was sent, at the
 * half of its life, so that it is sent once; `reminderClaimedAt`, when a server claimed the reminder it is sending,
 * so that two servers never both send it; and `inviteType`, the type the invitation was sent as, so that its reminder
 * is the same email.
 *
 * Purely additive: no existing column, index or row is changed, and nothing is backfilled. Each column is looked for
 * first, so running `up` again issues no DDL. `down` drops these columns, and nothing else.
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
		for (const [column, type] of COLUMNS) {
			await addColumnIfMissing(queryRunner, TABLE, column, type);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		const dialect = migrationDialect(queryRunner);
		const tableName = quoteIdentifierFor(dialect, TABLE);
		for (const [column] of [...COLUMNS].reverse()) {
			const columnExists = await hasColumn(queryRunner, TABLE, column);
			if (!columnExists) {
				continue;
			}
			const columnName = quoteIdentifierFor(dialect, column);
			await queryRunner.query(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
		}
	}
}
