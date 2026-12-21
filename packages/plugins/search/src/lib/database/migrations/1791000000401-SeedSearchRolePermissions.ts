import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import { grantDefaultRolePermissions, migrationDialect } from '@gauzy/core';
import { SEARCH_PERMISSION_CONTRIBUTIONS } from '../../search.permissions';

/** The lock of this package's data steps, so an API and a worker starting together run each one once. */
export const SEARCH_MIGRATION_LOCK = 'gauzy-search:migrations';

/**
 * Gives the roles of every existing tenant the search permissions their `defaultFor` names: employees search, and
 * administrators also rebuild the index and maintain its definitions. A tenant provisioned from now on receives them
 * from the seed, while the permission reload of the platform gives searching and rebuilding to the super admin only,
 * so the search routes would refuse the administrators and employees of a tenant that exists today.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing.
 */
export class SeedSearchRolePermissions1791000000401 implements MigrationInterface {
	name = 'SeedSearchRolePermissions1791000000401';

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
		await grantDefaultRolePermissions(queryRunner, SEARCH_MIGRATION_LOCK, SEARCH_PERMISSION_CONTRIBUTIONS);
	}
}
