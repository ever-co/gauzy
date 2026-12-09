import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { DatabaseTypeEnum } from '@gauzy/config';
import { lockMigrations, MigrationDialect } from '@gauzy/core';
import {
	addTenantOrderFeatureToggles,
	enableStoredOrderFeatureToggles,
	ORDER_MIGRATIONS_LOCK,
	withOrderMigrationsMysqlLock
} from '../order-feature-toggles';

/**
 * Switches `FEATURE_ORDER` on for every tenant that holds an order or a cart, before the order routes start reading
 * it.
 *
 * Every stored toggle of such a tenant is switched on, tenant-wide and per organization, and a tenant-wide enabled
 * toggle is written where the tenant has none, so no tenant that sells through orders or carts loses a route it
 * answers today.
 */
export class EnableOrderFeatureForTenantsWithOrders1791000020180 implements MigrationInterface {
	name = 'EnableOrderFeatureForTenantsWithOrders1791000020180';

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
	 * Changes nothing. Switching the toggles off again would refuse the order routes to tenants that hold orders,
	 * and the rows written here carry the value every newly provisioned tenant gets anyway.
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
		await this.enableForTenantsUsingOrders(queryRunner, 'postgres');
	}

	/**
	 * SqliteDB and BetterSQlite3DB Up Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.enableForTenantsUsingOrders(queryRunner, 'sqlite');
	}

	/**
	 * MySQL Up Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withOrderMigrationsMysqlLock(queryRunner, () => this.enableForTenantsUsingOrders(queryRunner, 'mysql'));
	}

	private async enableForTenantsUsingOrders(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
		await enableStoredOrderFeatureToggles(queryRunner, dialect);
		await addTenantOrderFeatureToggles(queryRunner, dialect, 'tenantsUsingOrders');
	}
}
