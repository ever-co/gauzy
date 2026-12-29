import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	MigrationColumnType,
	addColumnIfMissing,
	hasColumn,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor
} from '../migration-helpers';

const TABLE = 'warehouse_product_variant';

const LOCK_KEY = 'gauzy-core:migrations';

const COLUMNS: readonly string[] = ['inTransitQuantity', 'requestedQuantity', 'plannedQuantity'];

const QUANTITY: MigrationColumnType = {
	postgres: 'numeric(20,6) NOT NULL DEFAULT 0',
	mysql: 'decimal(20,6) NOT NULL DEFAULT 0',
	sqlite: 'numeric(20,6) NOT NULL DEFAULT (0)'
};

/**
 * The figures of a stock level that say what is still to come beside `incomingQuantity`: the part of it already on its
 * way, the quantity asked for on open requisitions, and the quantity production is to add.
 *
 * Additive only: every existing level starts at zero, and no figure it already has changes. `incomingQuantity` keeps
 * its meaning: approved purchase orders and inbound transfers, not yet received.
 *
 * Every step checks first, so running `up` again issues no DDL; the PostgreSQL run holds the core set's advisory
 * lock. `down` drops the columns on PostgreSQL and MySQL; SQLite keeps them, like every column added to a core table.
 */
export class AddStockLevelProjection1791000085910 implements MigrationInterface {
	name = 'AddStockLevelProjection1791000085910';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, LOCK_KEY);

		for (const column of COLUMNS) {
			await addColumnIfMissing(queryRunner, TABLE, column, QUANTITY);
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
		for (const column of COLUMNS) {
			if (await hasColumn(queryRunner, TABLE, column)) {
				const table = quoteIdentifierFor(dialect, TABLE);
				await queryRunner.query(`ALTER TABLE ${table} DROP COLUMN ${quoteIdentifierFor(dialect, column)}`);
			}
		}
	}
}
