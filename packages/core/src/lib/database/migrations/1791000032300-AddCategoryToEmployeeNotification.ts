import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	addColumnIfMissing,
	hasColumn,
	lockMigrations,
	MigrationColumnType,
	migrationDialect,
	quoteIdentifierFor
} from '../migration-helpers';

const TABLE = 'employee_notification';

const COLUMN = 'category';

/** The column's type on each dialect, as TypeORM creates it for the entity. */
const CATEGORY_TYPE: MigrationColumnType = {
	postgres: 'character varying(64)',
	mysql: 'varchar(64) NULL',
	sqlite: 'varchar(64)'
};

const LOCK_KEY = 'gauzy-core:employee-notification-category';

/**
 * Adds `employee_notification.category` (nullable `varchar(64)`): the category a plugin declared for a notice sent
 * through `NOTIFICATION_DISPATCHER`. Its index comes in `1791000032310-AddEmployeeNotificationCategoryIndex`, built
 * without blocking the table.
 *
 * Nothing is backfilled: every notification filed before reads null, the category of the platform's own kinds,
 * whose category is their `type`, so every existing row reads and behaves as before. The column is nullable with no
 * default, so adding it rewrites no row (a catalog-only change on Postgres 11+).
 *
 * Running `up` twice is harmless (a column check on every dialect), and the migration lock of the shared helpers
 * makes two processes that boot at the same time against one Postgres database run it one after the other.
 *
 * `down` drops the column on Postgres and MySQL. SQLite keeps it, as every additive column of this platform is kept
 * on the embedded dialect; a kept nullable column is invisible to a build without the entity member.
 */
export class AddCategoryToEmployeeNotification1791000032300 implements MigrationInterface {
	name = 'AddCategoryToEmployeeNotification1791000032300';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		// Refuses any other database before the first statement.
		migrationDialect(queryRunner);
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}
		await lockMigrations(queryRunner, LOCK_KEY);
		await addColumnIfMissing(queryRunner, TABLE, COLUMN, CATEGORY_TYPE);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		const dialect = migrationDialect(queryRunner);
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}
		if (dialect === 'sqlite') {
			console.log(chalk.gray(`${this.name}: the embedded dialect keeps its additive columns.`));
			return;
		}
		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await hasColumn(queryRunner, TABLE, COLUMN))) {
			return;
		}
		const tableName = quoteIdentifierFor(dialect, TABLE);
		const columnName = quoteIdentifierFor(dialect, COLUMN);
		await queryRunner.query(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
	}
}
