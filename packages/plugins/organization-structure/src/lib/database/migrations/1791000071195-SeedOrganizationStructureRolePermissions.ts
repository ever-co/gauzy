import { MigrationInterface, QueryRunner } from 'typeorm';
import { grantDefaultRolePermissions } from '@gauzy/core';
import { ORGANIZATION_STRUCTURE_PERMISSION_CONTRIBUTIONS } from '../../organization-structure.permissions';
import { ORGANIZATION_STRUCTURE_MIGRATION_LOCK } from '../organization-structure-migration-start';

/**
 * Gives the roles of every existing tenant the organization structure permissions their `defaultFor` names: reading
 * the structure to administrators, managers and viewers, editing it, its defaults, sharing, setup, demo data, sandbox
 * and the shareholder register to administrators, and deleting transactions to the super admin. A tenant provisioned
 * from now on receives them from the seed, while the permission reload of the platform adds its own permissions only,
 * so a tenant that exists today would be refused them.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing.
 */
export class SeedOrganizationStructureRolePermissions1791000071195 implements MigrationInterface {
	name = 'SeedOrganizationStructureRolePermissions1791000071195';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await grantDefaultRolePermissions(
			queryRunner,
			ORGANIZATION_STRUCTURE_MIGRATION_LOCK,
			ORGANIZATION_STRUCTURE_PERMISSION_CONTRIBUTIONS
		);
	}

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}
}
