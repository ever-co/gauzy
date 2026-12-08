import { MigrationInterface, QueryRunner } from 'typeorm';
import { grantDefaultRolePermissions } from '@gauzy/core';
import { BUSINESS_DOCUMENTS_PERMISSIONS } from '../../business-documents.permissions';
import { BUSINESS_DOCUMENTS_MIGRATION_LOCK } from '../business-documents-migration-start';

/**
 * Gives the roles of every existing tenant the business document permissions their `defaultFor` names: reading
 * documents to every role that works on them, closing lines, recurrences and bulk runs to managers, change requests to
 * data entry, and numbering, tolerance, change approval and policy to administrators. A tenant provisioned from now on
 * receives them from the seed, while the permission reload of the platform adds its own permissions only, so a tenant
 * that exists today would be refused them.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing.
 */
export class SeedBusinessDocumentsRolePermissions1791000070195 implements MigrationInterface {
	name = 'SeedBusinessDocumentsRolePermissions1791000070195';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await grantDefaultRolePermissions(
			queryRunner,
			BUSINESS_DOCUMENTS_MIGRATION_LOCK,
			BUSINESS_DOCUMENTS_PERMISSIONS
		);
	}

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}
}
