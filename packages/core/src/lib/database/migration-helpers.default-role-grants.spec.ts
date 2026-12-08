import type { PluginPermissionContribution } from '@gauzy/plugin';
import { databaseScopedMysqlLockName, grantDefaultRolePermissions } from './migration-helpers';
import {
	advisoryLockStatement,
	expectedAcmeGrants,
	expectedGrantRows,
	insertedGrants,
	IRoleGrantDatabase,
	isWrite,
	mysqlLockOf,
	openRoleGrantDatabase,
	RECORDED_MYSQL_DATABASE,
	recordingRunner
} from './testing/role-grant-step';

const ACME_LOCK = 'gauzy-acme:migrations';

const CONTRIBUTIONS: PluginPermissionContribution[] = [
	{ value: 'ACME_VIEW', label: 'View', defaultFor: ['SUPER_ADMIN', 'ADMIN', 'EMPLOYEE'] },
	{ value: 'ACME_EDIT', label: 'Edit', defaultFor: ['SUPER_ADMIN', 'ADMIN'] },
	{ value: 'ACME_SEND', label: 'Send' }
];

describe('grantDefaultRolePermissions', () => {
	describe('on SQLite', () => {
		let database: IRoleGrantDatabase;

		beforeEach(async () => {
			database = await openRoleGrantDatabase();
		});

		afterEach(async () => {
			await database.close();
		});

		it('switches on for every live role of every tenant what its defaults name, and for no other role', async () => {
			await grantDefaultRolePermissions(database.queryRunner, ACME_LOCK, CONTRIBUTIONS);

			expect(await database.grants()).toEqual(expectedGrantRows(CONTRIBUTIONS));
			expect(await database.grants()).toContainEqual({
				roleId: 'globex-EMPLOYEE',
				permission: 'ACME_VIEW',
				enabled: 1
			});
		});

		it('gives nothing to a role a tenant created under a name no tenant is provisioned with', async () => {
			const withUnknownRole = [{ value: 'ACME_VIEW', label: 'View', defaultFor: ['ACCOUNTANT', 'ADMIN'] }];

			await grantDefaultRolePermissions(database.queryRunner, ACME_LOCK, withUnknownRole);

			const roles = (await database.grants()).map((row) => row.roleId);
			expect(roles).toEqual(['acme-ADMIN', 'globex-ADMIN']);
		});

		it('leaves a grant an administrator switched off as it is', async () => {
			await database.switchOffAsAdministrator('acme-ADMIN', 'ACME_EDIT');

			await grantDefaultRolePermissions(database.queryRunner, ACME_LOCK, CONTRIBUTIONS);

			expect(await database.grants()).toContainEqual({
				roleId: 'acme-ADMIN',
				permission: 'ACME_EDIT',
				enabled: 0
			});
		});

		it('writes nothing when it runs again', async () => {
			await grantDefaultRolePermissions(database.queryRunner, ACME_LOCK, CONTRIBUTIONS);
			const once = await database.grants();
			const query = jest.spyOn(database.queryRunner, 'query');

			await grantDefaultRolePermissions(database.queryRunner, ACME_LOCK, CONTRIBUTIONS);

			expect(query.mock.calls.filter(([sql]) => isWrite(sql))).toEqual([]);
			expect(await database.grants()).toEqual(once);
		});
	});

	describe('on MySQL', () => {
		it("reads and inserts under the set's named lock for the database, released last", async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await grantDefaultRolePermissions(queryRunner, ACME_LOCK, CONTRIBUTIONS);

			const lockName = databaseScopedMysqlLockName(ACME_LOCK, RECORDED_MYSQL_DATABASE);
			expect(statements[0].sql).toBe('SELECT DATABASE() AS `database`');
			expect(mysqlLockOf(statements)).toEqual({ taken: lockName, releasedLast: lockName, everyWriteHeld: true });
			expect(insertedGrants(statements)).toEqual(expectedAcmeGrants(CONTRIBUTIONS));
		});

		it('writes nothing when another process keeps the lock', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', { acquired: 0 });

			await expect(grantDefaultRolePermissions(queryRunner, ACME_LOCK, CONTRIBUTIONS)).rejects.toThrow(
				/Could not acquire the MySQL migration lock/
			);
			expect(statements.some((statement) => isWrite(statement.sql))).toBe(false);
		});
	});

	describe('on PostgreSQL', () => {
		it("serializes through the set's advisory lock, with no named lock", async () => {
			const { queryRunner, statements } = recordingRunner('postgres');

			await grantDefaultRolePermissions(queryRunner, ACME_LOCK, CONTRIBUTIONS);

			expect(statements[0]).toEqual(advisoryLockStatement(ACME_LOCK));
			expect(statements.some((statement) => statement.sql.includes('GET_LOCK'))).toBe(false);
			expect(insertedGrants(statements)).toEqual(expectedAcmeGrants(CONTRIBUTIONS));
		});
	});
});
