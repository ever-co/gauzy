import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { addColumnIfMissing, hasColumn, lockMigrations, migrationDialect, MigrationColumnType } from '../migration-helpers';

const TABLE = 'organization_sprint';
const COLUMN = 'plannedHours';

/** The key that serialises concurrent runs of this migration. */
const LOCK_KEY = 'gauzy-core:organization-sprint-planned-hours:migrations';

/** JSON on each dialect, nullable: `jsonb` on PostgreSQL, `json` on MySQL, `simple-json` text on SQLite. */
const JSON_TYPE: MigrationColumnType = {
	postgres: 'jsonb',
	mysql: 'json NULL',
	sqlite: 'text'
};

/**
 * [GARD] Adds `organization_sprint.plannedHours` (nullable JSON): the hours each person is planned to work in the
 * sprint, as employee id → hours. Set in the "New sprint" dialog and changed by the sprint's creator.
 *
 * Nothing is backfilled: the sprints made before have no plan (NULL). Running `up` again changes nothing.
 * `down` drops the column on PostgreSQL and MySQL; SQLite keeps it, as the platform keeps additive columns there.
 */
export class AddOrganizationSprintPlannedHours1791000095800 implements MigrationInterface {
	name = 'AddOrganizationSprintPlannedHours1791000095800';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable(TABLE))) {
			return;
		}
		await addColumnIfMissing(queryRunner, TABLE, COLUMN, JSON_TYPE);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));

		await lockMigrations(queryRunner, LOCK_KEY);
		if (!(await queryRunner.hasTable(TABLE)) || !(await hasColumn(queryRunner, TABLE, COLUMN))) {
			return;
		}
		switch (migrationDialect(queryRunner)) {
			case 'postgres':
				await queryRunner.query(`ALTER TABLE "${TABLE}" DROP COLUMN "${COLUMN}"`);
				break;
			case 'mysql':
				await queryRunner.query(`ALTER TABLE \`${TABLE}\` DROP COLUMN \`${COLUMN}\``);
				break;
			case 'sqlite':
				console.log(chalk.gray(`${this.name}: the embedded dialect keeps its additive columns.`));
				break;
		}
	}
}
