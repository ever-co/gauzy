import { MigrationInterface, QueryRunner } from 'typeorm';
import { grantDefaultRolePermissions } from '@gauzy/core';
import { TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS } from '../../time-off-policies.permissions';
import { TIME_OFF_POLICIES_MIGRATION_LOCK } from '../time-off-policies-migration-start';

/**
 * Gives the roles of every existing tenant the time-off policies permissions their `defaultFor` names: requesting the
 * own time off to employees, managers and administrators, the reports to managers and administrators, and deciding,
 * allocating, encashing, backdating, block periods, the organization's calendar and the holiday calendars to
 * administrators. A tenant provisioned from now on receives them from the seed, while the permission reload of the
 * platform adds its own permissions only, so a tenant that exists today would be refused them.
 *
 * A role without a row for a grant gets one, switched on; a grant a tenant administrator decided is left as it is.
 * Running it again changes nothing.
 */
export class SeedTimeOffPoliciesRolePermissions1791000097195 implements MigrationInterface {
	name = 'SeedTimeOffPoliciesRolePermissions1791000097195';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await grantDefaultRolePermissions(
			queryRunner,
			TIME_OFF_POLICIES_MIGRATION_LOCK,
			TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS
		);
	}

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}
}
