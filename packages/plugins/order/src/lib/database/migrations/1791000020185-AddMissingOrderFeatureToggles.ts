import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';
import { lockMigrations } from '@gauzy/core';
import {
	addTenantOrderFeatureToggles,
	ORDER_MIGRATIONS_LOCK,
	withOrderMigrationsMysqlLock
} from '../order-feature-toggles';

/**
 * Writes an enabled tenant-wide `FEATURE_ORDER` toggle for every live tenant that has none, orders or not.
 *
 * A tenant with no row resolves the code to the deployment's configuration, which does not name it, rather than to
 * the catalogue default (on), so without this step a tenant that has not placed its first order yet would lose the
 * routes it answers today. A toggle already stored is left as it is, so a tenant without orders whose administrator
 * switched the code off stays off.
 */
export class AddMissingOrderFeatureToggles1791000020185 implements MigrationInterface {
	name = 'AddMissingOrderFeatureToggles1791000020185';

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		switch (queryRunner.connection.options.type as DatabaseTypeEnum) {
			case DatabaseTypeEnum.sqlite:
			case DatabaseTypeEnum.betterSqlite3:
				await this.sqliteUpQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.postgres:
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case DatabaseTypeEnum.mysql:
				await this.mysqlUpQueryRunner(queryRunner);
				break;
			default:
				throw Error(`Unsupported database: ${queryRunner.connection.options.type}`);
		}
	}

	/**
	 * Down Migration
	 *
	 * Changes nothing. The rows written here hold the catalogue default and cannot be told apart from the ones
	 * tenant provisioning writes; removing them would refuse the order routes to those tenants.
	 */
	public async down(): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
	}

	/**
	 * PostgresDB Up Migration
	 *
	 * @param queryRunner
	 */
	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, ORDER_MIGRATIONS_LOCK);
		await addTenantOrderFeatureToggles(queryRunner, 'postgres', 'everyLiveTenant');
	}

	/**
	 * SqliteDB and BetterSQlite3DB Up Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await addTenantOrderFeatureToggles(queryRunner, 'sqlite', 'everyLiveTenant');
	}

	/**
	 * MySQL Up Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withOrderMigrationsMysqlLock(queryRunner, () =>
			addTenantOrderFeatureToggles(queryRunner, 'mysql', 'everyLiveTenant')
		);
	}
}
