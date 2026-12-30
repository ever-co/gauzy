import { MigrationInterface, QueryRunner } from 'typeorm';
import { grantDefaultRolePermissions } from '@gauzy/core';
import { MANUFACTURING_PERMISSION_CONTRIBUTIONS } from '../../manufacturing.permissions';
import { MANUFACTURING_MIGRATION_LOCK } from '../manufacturing-migration-start';

/**
 * Gives the roles of every existing tenant the manufacturing permissions their `defaultFor` names: all of them to
 * administrators, and to managers the reading, the drafts, the costs and the designs. A tenant provisioned from now on
 * receives them from the seed, while the permission reload of the platform adds its own permissions only, so a tenant
 * that exists today would be refused them.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing.
 */
export class SeedManufacturingRolePermissions1791000089195 implements MigrationInterface {
	name = 'SeedManufacturingRolePermissions1791000089195';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await grantDefaultRolePermissions(
			queryRunner,
			MANUFACTURING_MIGRATION_LOCK,
			MANUFACTURING_PERMISSION_CONTRIBUTIONS
		);
	}

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}
}
