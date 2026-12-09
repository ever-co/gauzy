import { MigrationInterface, QueryRunner } from 'typeorm';
import { REPORT_BUILDER_PERMISSION_CONTRIBUTIONS } from '../../report-builder.permissions';
import { startReportBuilderMigration } from '../report-builder-migration-start';
import { withReportBuilderMysqlLock } from '../report-builder-mysql-lock';
import { grantRolePermissions, RoleGrants, roleGrantsOf } from '../report-builder-role-grants';

/**
 * What each role of an existing tenant receives: the roles the permission contributions' `defaultFor` names, the same
 * grants the seed gives a tenant it provisions (a tenant created by sign-up gets none yet). Sending reports to outside
 * addresses is granted to no role.
 */
export const REPORT_BUILDER_ROLE_GRANTS: RoleGrants = roleGrantsOf(REPORT_BUILDER_PERMISSION_CONTRIBUTIONS);

/**
 * Gives the roles of every existing tenant the report builder's default permissions.
 *
 * `defaultFor` reaches only the tenants the seed provisions once the plugin is loaded: the permission reload of the
 * platform adds its own permissions only, so without this every user of an existing tenant would be refused the
 * report builder the day an administrator switches it on. A role without a row for a grant gets one, switched on; a
 * row a tenant administrator changed is left as it is. Running it again changes nothing. Two processes starting
 * together run it one after the other: under the set's lock on PostgreSQL, under the database's named lock on MySQL.
 *
 * The rows are inert while the feature is off: no route reads them before the report builder's own routes, which
 * answer only tenants with `FEATURE_REPORT_BUILDER` on.
 */
export class SeedReportBuilderRolePermissions1791000037995 implements MigrationInterface {
	name = 'SeedReportBuilderRolePermissions1791000037995';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startReportBuilderMigration(queryRunner);
		await withReportBuilderMysqlLock(queryRunner, () =>
			grantRolePermissions(queryRunner, REPORT_BUILDER_ROLE_GRANTS)
		);
	}

	public async down(): Promise<void> {
		// Changes nothing: a grant may have been switched off, back on or given to another role by a tenant
		// administrator since this ran, and the rows are inert without the routes that read them.
	}
}
