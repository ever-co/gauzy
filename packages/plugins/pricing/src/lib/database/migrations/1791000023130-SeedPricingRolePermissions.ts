import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { grantDefaultRolePermissions, migrationDialect } from '@gauzy/core';
import { PRICING_PERMISSIONS } from '../../pricing.permissions';
import { PRICING_MIGRATIONS_LOCK } from '../pricing-migration-sql';

/**
 * Gives the roles of every existing tenant the pricing permissions their `defaultFor` names, among them overriding a
 * pricing guard, editing the pricing settings and reading the pricing insights, which the platform's own defaults do
 * not list. A tenant provisioned from now on receives them from the seed, while the permission reload of the platform
 * adds its own permissions only, so a tenant that exists today would be refused them.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing.
 */
export class SeedPricingRolePermissions1791000023130 implements MigrationInterface {
	name = 'SeedPricingRolePermissions1791000023130';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));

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

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.grantDefaults(queryRunner);
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.grantDefaults(queryRunner);
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.grantDefaults(queryRunner);
	}

	/** One step for every dialect: it reads the dialect itself and takes the lock that dialect calls for. */
	private async grantDefaults(queryRunner: QueryRunner): Promise<void> {
		await grantDefaultRolePermissions(queryRunner, PRICING_MIGRATIONS_LOCK, PRICING_PERMISSIONS);
	}
}
