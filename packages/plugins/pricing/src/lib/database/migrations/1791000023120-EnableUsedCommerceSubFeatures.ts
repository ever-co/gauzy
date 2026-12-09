import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { lockMigrations, MigrationDialect, migrationDialect } from '@gauzy/core';
import { IFeatureInUse, keepFeatureOnForTenantsUsingIt, Quote } from '../feature-in-use';
import { PRICING_MIGRATIONS_LOCK, withMysqlMigrationLock } from '../pricing-migration-sql';

/** A price or a list held in another currency than the organization it belongs to. */
function inAnotherCurrencyThanItsOrganization(q: Quote): string {
	return (
		`EXISTS (SELECT 1 FROM ${q('organization')} ${q('owner')} ` +
		`WHERE ${q('owner')}.${q('id')} = ${q('held')}.${q('organizationId')} ` +
		`AND UPPER(${q('owner')}.${q('currency')}) <> UPPER(${q('held')}.${q('currency')}))`
	);
}

/** A price with a quantity bound: a tier of its variant's price. */
function withAQuantityBound(q: Quote): string {
	return `${q('held')}.${q('minQuantity')} IS NOT NULL OR ${q('held')}.${q('maxQuantity')} IS NOT NULL`;
}

/** The three codes, each with the rows that show a tenant uses it; all three are off for a new tenant. */
export const USED_COMMERCE_SUB_FEATURES: readonly IFeatureInUse[] = [
	{ code: 'FEATURE_GIFT_CARDS', evidence: [{ table: 'gift_card' }], onByDefault: false },
	{
		code: 'FEATURE_PRICE_TIERS',
		evidence: [{ table: 'product_price', condition: withAQuantityBound }],
		onByDefault: false
	},
	{
		code: 'FEATURE_MULTI_CURRENCY',
		evidence: [
			{ table: 'product_price', condition: inAnotherCurrencyThanItsOrganization },
			{ table: 'price_list', condition: inAnotherCurrencyThanItsOrganization }
		],
		onByDefault: false
	}
];

/**
 * Switches `FEATURE_GIFT_CARDS`, `FEATURE_PRICE_TIERS` and `FEATURE_MULTI_CURRENCY` on for every tenant that
 * holds a gift card, a price with a quantity bound, or a price or list in another currency than its
 * organization's.
 *
 * No route or price service read these three codes until now, so a tenant used each capability whatever its
 * toggle said; once the gift-card routes and the tier and currency checks read them, such a tenant would lose
 * a capability it uses. A tenant that holds none of these rows keeps its toggles as they are, which is off for a
 * tenant that never switched them on; a live one without a tenant-wide toggle gets a disabled one, which resolves
 * as the missing row did and makes Settings > Features show the code off, as the routes now answer.
 *
 * Idempotent: a second run finds every toggle on and every tenant-wide row present.
 */
export class EnableUsedCommerceSubFeatures1791000023120 implements MigrationInterface {
	name = 'EnableUsedCommerceSubFeatures1791000023120';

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
	 * Changes nothing: a toggle switched on here cannot be told apart from one an administrator switched on, and
	 * switching it off would take away a capability the tenant uses.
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
		await enableUsedSubFeatures(queryRunner, 'postgres');
	}

	/**
	 * SqliteDB and BetterSQlite3DB Up Migration
	 *
	 * @param queryRunner
	 */
	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await enableUsedSubFeatures(queryRunner, 'sqlite');
	}

	/**
	 * MySQL Up Migration
	 *
	 * @param queryRunner
	 */
	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await withMysqlMigrationLock(queryRunner, () => enableUsedSubFeatures(queryRunner, 'mysql'));
	}
}

async function enableUsedSubFeatures(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	for (const feature of USED_COMMERCE_SUB_FEATURES) {
		await keepFeatureOnForTenantsUsingIt(queryRunner, dialect, feature);
	}
}
