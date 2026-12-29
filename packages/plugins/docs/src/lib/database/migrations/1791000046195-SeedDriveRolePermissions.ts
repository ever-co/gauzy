import { MigrationInterface, QueryRunner } from 'typeorm';
import { grantDefaultRolePermissions } from '@gauzy/core';
import { DOCS_PERMISSION_CONTRIBUTIONS } from '../../docs.permissions';
import { DOCS_MIGRATION_LOCK } from '../docs-migration-lock';

/**
 * Gives the roles of every existing tenant the drive permissions their `defaultFor` names: creating public links to
 * administrators and managers, the drive settings and retention labels to administrators, and the network drive to
 * administrators, managers and employees. A tenant provisioned from now on receives them when it is created, while the
 * permission reload of the platform adds its own permissions only, so a tenant that exists today would be refused them.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing. The permissions open nothing by themselves: the drive is off for every tenant.
 */
export class SeedDriveRolePermissions1791000046195 implements MigrationInterface {
	name = 'SeedDriveRolePermissions1791000046195';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await grantDefaultRolePermissions(queryRunner, DOCS_MIGRATION_LOCK, DOCS_PERMISSION_CONTRIBUTIONS);
	}

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}
}
