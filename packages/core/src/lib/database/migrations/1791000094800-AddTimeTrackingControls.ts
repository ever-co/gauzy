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

const TRUE_FLAG: MigrationColumnType = {
	postgres: 'boolean NOT NULL DEFAULT true',
	mysql: 'tinyint NOT NULL DEFAULT 1',
	sqlite: 'boolean NOT NULL DEFAULT (1)'
};

const OPTIONAL_FLAG: MigrationColumnType = {
	postgres: 'boolean',
	mysql: 'tinyint NULL',
	sqlite: 'boolean'
};

/** The columns this migration adds, per table, in the order it adds them. */
const COLUMNS: Array<[string, string, MigrationColumnType]> = [
	['organization', 'timeFollowsTaskProject', FALSE_FLAG],
	['organization', 'allowWebTimer', TRUE_FLAG],
	['organization', 'measureActivityLevel', TRUE_FLAG],
	['time_slot', 'activityMeasured', OPTIONAL_FLAG]
];

/** The PostgreSQL lock shared by the core migrations written on the migration helpers. */
const LOCK_KEY = 'gauzy-core:migrations';

/**
 * Adds the organization's time tracking controls, each defaulted to what the platform did before it:
 * `timeFollowsTaskProject` (`false`: time stays under the project its entry named), `allowWebTimer` (`true`: the web
 * app's timer may be used) and `measureActivityLevel` (`true`: the desktop timer measures keyboard and mouse
 * activity). And `time_slot.activityMeasured`, nullable with no default: `false` marks a slot tracked while activity
 * was not measured; every existing slot stays empty, which reads as measured.
 *
 * Purely additive: no existing column, index or row is changed, and nothing is backfilled beyond the defaults. Each
 * column is looked for first, so running `up` again issues no DDL. `down` drops these columns, and nothing else.
 */
export class AddTimeTrackingControls1791000094800 implements MigrationInterface {
	name = 'AddTimeTrackingControls1791000094800';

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
