import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { lockMigrations, MigrationDialect, migrationDialect } from '@gauzy/core';
import { IFeatureInUse, keepFeatureOnForTenantsUsingIt } from '../feature-in-use';
import { PRICING_MIGRATIONS_LOCK, withMysqlMigrationLock } from '../pricing-migration-sql';

/**
 * The two module codes, each with the tables whose rows show a tenant uses it; both are on for a new tenant.
 * A promotion action, usage or budget always hangs off a promotion or a campaign, so those two tables and the
 * coupons are enough to find every tenant that uses promotions.
 */
export const USED_COMMERCE_MODULES: readonly IFeatureInUse[] = [
	{
		code: 'FEATURE_PRICING',
		evidence: [
			{ table: 'price_list' },
			{ table: 'product_price' },
			{ table: 'price_preference' },
			{ table: 'exchange_rate' }
		],
		onByDefault: true
	},
	{
		code: 'FEATURE_PROMOTION',
		evidence: [{ table: 'promotion' }, { table: 'coupon' }, { table: 'campaign' }],
		onByDefault: true
	}
];

/**
 * Keeps `FEATURE_PRICING` and `FEATURE_PROMOTION` on, before the pricing and promotion routes start reading them,
 * for every tenant that uses them.
 *
 * No route read either code until now, so a tenant whose toggle was stored off kept every route. Each stored
 * toggle of a tenant that holds a price list, a price, a price preference or an exchange rate (for pricing), or
 * a promotion, a coupon or a campaign (for promotions), is switched on, and a tenant-wide one is written where it
 * has none. Every live tenant without a tenant-wide toggle also gets an enabled one, data or not: the catalogue
 * switches both codes on for a new tenant, but a missing row resolves as off, so such a tenant would lose routes
 * it answers today only because its row is missing. A tenant without data whose toggle is stored off stays off.
 *
 * Idempotent: a second run finds every toggle on and every tenant-wide row present.
 */
export class EnablePricingAndPromotionForTenantsUsingThem1791000023125 implements MigrationInterface {
	name = 'EnablePricingAndPromotionForTenantsUsingThem1791000023125';

	/**
	 * Up Migration
	 *
	 * @param queryRunner
	 */
	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

		switch (migrationDialect(queryRunner)) {
			case 'sqlite':
				await this.sqliteUpQueryRunner(queryRunner);
				break;
			case 'postgres':
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case 'mysql':
				await this.mysqlUpQueryRunner(queryRunner);
				break;
		}
	}

	/**
	 * Down Migration
	 *
	 * Changes nothing: switching the toggles off again would refuse the routes to tenants that use them, and a
	 * row written here carries the value every new tenant gets anyway.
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
		await lockMigrations(queryRunner, PRICING_MIGRATIONS_LOCK);
		await enableUsedModules(queryRunner, 'postgres');
	}

	/**
	 * SqliteDB and BetterSQlite3DB Up Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await enableUsedModules(queryRunner, 'sqlite');
	}

	/**
	 * MySQL Up Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withMysqlMigrationLock(queryRunner, () => enableUsedModules(queryRunner, 'mysql'));
	}
}

async function enableUsedModules(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	for (const feature of USED_COMMERCE_MODULES) {
		await keepFeatureOnForTenantsUsingIt(queryRunner, dialect, feature);
	}
}
