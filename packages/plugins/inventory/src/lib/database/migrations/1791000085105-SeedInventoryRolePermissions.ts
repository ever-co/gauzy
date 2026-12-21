import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { grantDefaultRolePermissions, migrationDialect } from '@gauzy/core';
import { INVENTORY_PERMISSIONS } from '../../inventory.permissions';
import { INVENTORY_MIGRATIONS_LOCK } from './1791000085100-EnableInventoryForActiveTenants';

/**
 * Gives the roles of every existing tenant the stock permissions their `defaultFor` names: managers read, adjust and
 * transfer stock, employees and the data entry role read it, and administrators also reconcile it. A tenant
 * provisioned from now on receives them from the seed, while the permission reload of the platform gives them to the
 * super admin, and to the admin without reconciling, so the stock routes would refuse the managers, employees and data
 * entry of a tenant that exists today, and reconciling to its administrators.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing.
 */
export class SeedInventoryRolePermissions1791000085105 implements MigrationInterface {
	name = 'SeedInventoryRolePermissions1791000085105';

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
		// administrator since this ran, and a row written here cannot be told apart from theirs.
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
		await grantDefaultRolePermissions(queryRunner, INVENTORY_MIGRATIONS_LOCK, INVENTORY_PERMISSIONS);
	}
}
