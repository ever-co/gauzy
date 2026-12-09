import { MigrationInterface, QueryRunner } from 'typeorm';
import { RolesEnum } from '@gauzy/contracts';
import { lockMigrations } from '@gauzy/core';
import { AdminConsolePermissions } from '../../admin-console.permissions';
import { withAdminConsoleMysqlLock } from '../admin-console-migration-lock';
import { grantRolePermissions, RoleGrants } from '../role-permission-grants';
import { ADMIN_CONSOLE_MIGRATION_LOCK } from './1791000029100-CreateAdminJobsAndErrorsTables';

/**
 * The keys the jobs routes read, and the one role their defaults name: the super admin. The routes also require the
 * operator of the installation, so on a multi-tenant installation the super admin of a tenant holds the keys and is
 * still refused unless `EVER_OPERATOR_USER_IDS` lists them.
 */
export const ADMIN_JOBS_ROLE_GRANTS: RoleGrants = {
	[RolesEnum.SUPER_ADMIN]: [AdminConsolePermissions.ADMIN_JOBS_VIEW, AdminConsolePermissions.ADMIN_JOBS_MANAGE]
};

/**
 * Gives the super admin role of every existing tenant `ADMIN_JOBS_VIEW` and `ADMIN_JOBS_MANAGE`, the grants their
 * `defaultFor` gives a tenant seeded from now on: the permission reload reads the core defaults only, so without this
 * the jobs routes would refuse the operator of every installation that exists today. No other role receives them.
 */
export class SeedAdminJobsRolePermissions1791000029180 implements MigrationInterface {
	name = 'SeedAdminJobsRolePermissions1791000029180';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, ADMIN_CONSOLE_MIGRATION_LOCK);
		await withAdminConsoleMysqlLock(queryRunner, () => grantRolePermissions(queryRunner, ADMIN_JOBS_ROLE_GRANTS));
	}

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}
}
