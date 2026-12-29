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

const FALSE_FLAG: MigrationColumnType = {
	postgres: 'boolean NOT NULL DEFAULT false',
	mysql: 'tinyint NOT NULL DEFAULT 0',
	sqlite: 'boolean NOT NULL DEFAULT (0)'
};

const OPTIONAL_TEXT: MigrationColumnType = {
	postgres: 'text',
	mysql: 'text NULL',
	sqlite: 'text'
};

const OPTIONAL_TIMESTAMP: MigrationColumnType = {
	postgres: 'TIMESTAMP',
	mysql: 'datetime NULL',
	sqlite: 'datetime'
};

/** The columns this migration adds, per table, in the order it adds them. */
const COLUMNS: Array<[string, string, MigrationColumnType]> = [
	['task_status', 'isWaiting', FALSE_FLAG],
	['task_status', 'isClosed', FALSE_FLAG],
	['task_status', 'customerLabels', OPTIONAL_TEXT],
	['comment', 'isPinned', FALSE_FLAG],
	['comment', 'pinnedAt', OPTIONAL_TIMESTAMP]
];

/** The PostgreSQL lock shared by the core migrations written on the migration helpers. */
const LOCK_KEY = 'gauzy-core:migrations';

/**
 * Adds what the helpdesk needs on two core tables. A task status can say that a ticket is waiting (`isWaiting`) or
 * closed for good (`isClosed`), and what customers read instead of its name (`customerLabels`, a JSON object by
 * language). A comment can be kept on top of its ticket (`isPinned`, `pinnedAt`).
 *
 * Every existing status and comment gets `false` or nothing, which is what it means today: no task or comment screen
 * reads these columns. Purely additive: no existing column, index or row value is changed. Each column is looked for
 * first, so running `up` again issues no DDL. `down` drops these columns, and nothing else.
 */
export class AddHelpdeskTaskColumns1791000050900 implements MigrationInterface {
	name = 'AddHelpdeskTaskColumns1791000050900';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		for (const [table, column, type] of COLUMNS) {
			if (await queryRunner.hasTable(table)) {
				await addColumnIfMissing(queryRunner, table, column, type);
			}
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		const dialect = migrationDialect(queryRunner);
		for (const [table, column] of [...COLUMNS].reverse()) {
			if (!(await queryRunner.hasTable(table)) || !(await hasColumn(queryRunner, table, column))) {
				continue;
			}
			const tableName = quoteIdentifierFor(dialect, table);
			const columnName = quoteIdentifierFor(dialect, column);
			await queryRunner.query(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
		}
	}
}
