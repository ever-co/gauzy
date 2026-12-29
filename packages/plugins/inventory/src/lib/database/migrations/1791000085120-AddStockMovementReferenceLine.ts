import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	addColumnIfMissing,
	createIndexIfMissing,
	hasColumn,
	hasIndex,
	lockMigrations,
	MigrationColumnType,
	migrationDialect,
	MigrationIndexSpec
} from '@gauzy/core';
import { INVENTORY_MIGRATIONS_LOCK } from './1791000085100-EnableInventoryForActiveTenants';

const TABLE = 'stock_movement';
const COLUMN = 'referenceLineId';

const LINE_ID: MigrationColumnType = {
	postgres: 'uuid',
	mysql: 'varchar(36) NULL',
	sqlite: 'varchar'
};

const HAS_LINE = `"${COLUMN}" IS NOT NULL`;

/** Every movement written so far names no line, so the partial index starts empty where the database has one. */
const LINE_INDEX: MigrationIndexSpec = {
	name: 'IDX_stock_movement_reference_line',
	columns: [COLUMN],
	where: { postgres: HAS_LINE, sqlite: HAS_LINE }
};

/**
 * Adds `stock_movement.referenceLineId`: the line of the document that caused a movement, beside the document
 * (`referenceId`) the ledger already names.
 *
 * It is nullable, without a default and without a foreign key: a movement whose document has no lines keeps it empty,
 * and the line may belong to a package that is not installed. No existing row, column or index changes, so the
 * append-only triggers of the table do not fire. Running `up` again issues no DDL; `down` drops the index and the
 * column.
 */
export class AddStockMovementReferenceLine1791000085120 implements MigrationInterface {
	name = 'AddStockMovementReferenceLine1791000085120';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, INVENTORY_MIGRATIONS_LOCK);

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
		await lockMigrations(queryRunner, INVENTORY_MIGRATIONS_LOCK);

		const isMysql = migrationDialect(queryRunner) === 'mysql';
		if (await hasIndex(queryRunner, TABLE, LINE_INDEX.name)) {
			await queryRunner.query(
				isMysql
					? 'DROP INDEX `IDX_stock_movement_reference_line` ON `stock_movement`'
					: 'DROP INDEX "IDX_stock_movement_reference_line"'
			);
		}
		if (await hasColumn(queryRunner, TABLE, COLUMN)) {
			await queryRunner.query(
				isMysql
					? 'ALTER TABLE `stock_movement` DROP COLUMN `referenceLineId`'
					: 'ALTER TABLE "stock_movement" DROP COLUMN "referenceLineId"'
			);
		}
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addLine(queryRunner);
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addLine(queryRunner);
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addLine(queryRunner);
	}

	/** The helpers write each dialect's statements from the types above, and skip what is already there. */
	private async addLine(queryRunner: QueryRunner): Promise<void> {
		await addColumnIfMissing(queryRunner, TABLE, COLUMN, LINE_ID);
		await createIndexIfMissing(queryRunner, TABLE, LINE_INDEX);
	}
}
