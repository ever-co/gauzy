import { MigrationInterface, QueryRunner } from 'typeorm';
import { grantDefaultRolePermissions } from '@gauzy/core';
import { PAYROLL_PERMISSION_CONTRIBUTIONS } from '../../payroll.permissions';
import { PAYROLL_MIGRATION_LOCK } from '../payroll-migration-start';

/**
 * Gives the roles of every existing tenant the payroll permissions their `defaultFor` names: every key to
 * administrators and self-service to employees. A tenant provisioned from now on receives them from the seed or at
 * sign-up, while the permission reload of the platform adds its own permissions only, so a tenant that exists today
 * would be refused them.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing.
 */
export class SeedPayrollRolePermissions1791000098195 implements MigrationInterface {
	name = 'SeedPayrollRolePermissions1791000098195';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await grantDefaultRolePermissions(queryRunner, PAYROLL_MIGRATION_LOCK, PAYROLL_PERMISSION_CONTRIBUTIONS);
	}

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}
}
