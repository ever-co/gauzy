import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	MigrationColumnType,
	addColumnIfMissing,
	hasColumn,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor
} from '@gauzy/core';

const PRODUCT_RELATION = 'product_relation';

const LOCK_KEY = 'gauzy-catalog:migrations';

const FALSE_BY_DEFAULT: MigrationColumnType = {
	postgres: 'boolean NOT NULL DEFAULT false',
	mysql: 'tinyint NOT NULL DEFAULT 0',
	sqlite: 'boolean NOT NULL DEFAULT (0)'
};

const OPTIONAL_RATIO: MigrationColumnType = {
	postgres: 'numeric(20,6)',
	mysql: 'decimal(20,6) NULL',
	sqlite: 'numeric(20,6)'
};

/** `isBidirectional`: an alternative that applies both ways. `ratio`: how much of the alternative replaces one. */
const ADDED_COLUMNS = [
	{ name: 'isBidirectional', type: FALSE_BY_DEFAULT },
	{ name: 'ratio', type: OPTIONAL_RATIO }
];

/**
 * The columns alternatives need on `product_relation`. Additive only: a new flag defaulted to `false` (every
 * existing relation is one-way, as it is read today) and a nullable ratio. `type` is a 16-character text column
 * with no rule on its values, so the alternative type needs no change here, and `position` exists since the table
 * was created.
 *
 * Every step checks first, so running `up` again issues no DDL. `down` drops the two columns on PostgreSQL and
 * MySQL; SQLite keeps its additive columns, as every additive column of the platform is kept on the embedded
 * database.
 */
export class ExtendProductRelation1791000022120 implements MigrationInterface {
	name = 'ExtendProductRelation1791000022120';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, LOCK_KEY);

		switch (migrationDialect(queryRunner)) {
			case 'postgres':
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case 'mysql':
				await this.mysqlUpQueryRunner(queryRunner);
				break;
			case 'sqlite':
				await this.sqliteUpQueryRunner(queryRunner);
				break;
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);

		if (dialect === 'sqlite') {
			console.log(chalk.gray(`${this.name}: the embedded database keeps its additive columns.`));
			return;
		}
		for (const added of ADDED_COLUMNS) {
			if (!(await hasColumn(queryRunner, PRODUCT_RELATION, added.name))) {
				continue;
			}
			const tableName = quoteIdentifierFor(dialect, PRODUCT_RELATION);
			const columnName = quoteIdentifierFor(dialect, added.name);
			await queryRunner.query(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
		}
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addColumns(queryRunner);
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addColumns(queryRunner);
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addColumns(queryRunner);
	}

	/** The helpers write each dialect's `ADD COLUMN` from the types above. */
	private async addColumns(queryRunner: QueryRunner): Promise<void> {
		if (!(await queryRunner.hasTable(PRODUCT_RELATION))) {
			return;
		}
		for (const added of ADDED_COLUMNS) {
			await addColumnIfMissing(queryRunner, PRODUCT_RELATION, added.name, added.type);
		}
	}
}
