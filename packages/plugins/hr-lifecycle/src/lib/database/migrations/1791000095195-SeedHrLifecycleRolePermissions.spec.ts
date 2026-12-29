/**
 * The HR lifecycle grant step on a real SQLite database, and its MySQL and PostgreSQL statements through a runner
 * that records them.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { databaseScopedMysqlLockName } from '@gauzy/core';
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
} from '@gauzy/core/src/lib/database/testing/role-grant-step';
import { HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS } from '../../hr-lifecycle.permissions';
import { HR_LIFECYCLE_MIGRATION_LOCK } from '../hr-lifecycle-migration-start';
import { SeedHrLifecycleRolePermissions1791000095195 } from './1791000095195-SeedHrLifecycleRolePermissions';

describe('SeedHrLifecycleRolePermissions1791000095195', () => {
	const migration = () => new SeedHrLifecycleRolePermissions1791000095195();

	describe('on SQLite', () => {
		let database: IRoleGrantDatabase;

		beforeEach(async () => {
			database = await openRoleGrantDatabase();
		});

		afterEach(async () => {
			await database.close();
		});

		it('switches on for every live role of every tenant what the same role of a new tenant gets', async () => {
			await migration().up(database.queryRunner);

			const rows = await database.grants();
			expect(rows).toEqual(expectedGrantRows(HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS));
			expect(rows).toContainEqual({
				roleId: 'acme-EMPLOYEE',
				permission: 'HR_SELF_SERVICE',
				enabled: 1
			});
			expect(rows).not.toContainEqual({
				roleId: 'acme-MANAGER',
				permission: 'HR_PERSONAL_DATA_VIEW',
				enabled: 1
			});
		});

		it('leaves a grant an administrator switched off as it is', async () => {
			await database.switchOffAsAdministrator('acme-ADMIN', 'HR_PERSONAL_DATA_VIEW');

			await migration().up(database.queryRunner);

			const rows = await database.grants();
			expect(rows).toContainEqual({
				roleId: 'acme-ADMIN',
				permission: 'HR_PERSONAL_DATA_VIEW',
				enabled: 0
			});
		});

		it('writes nothing when it runs again, and changes nothing when it is reverted', async () => {
			await migration().up(database.queryRunner);
			const once = await database.grants();
			const query = jest.spyOn(database.queryRunner, 'query');

			await migration().up(database.queryRunner);
			await migration().down();

			expect(query.mock.calls.filter(([sql]) => isWrite(sql))).toEqual([]);
			expect(await database.grants()).toEqual(once);
		});
	});

	it("on MySQL, reads and inserts under the HR lifecycle set's named lock for the database, released last", async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await migration().up(queryRunner);

		const lockName = databaseScopedMysqlLockName(HR_LIFECYCLE_MIGRATION_LOCK, RECORDED_MYSQL_DATABASE);
		expect(mysqlLockOf(statements)).toEqual({ taken: lockName, releasedLast: lockName, everyWriteHeld: true });
		expect(insertedGrants(statements)).toEqual(expectedAcmeGrants(HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS));
	});

	it("on PostgreSQL, serializes through the HR lifecycle set's advisory lock first", async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await migration().up(queryRunner);

		expect(statements[0]).toEqual(advisoryLockStatement(HR_LIFECYCLE_MIGRATION_LOCK));
		expect(insertedGrants(statements)).toEqual(expectedAcmeGrants(HR_LIFECYCLE_PERMISSION_CONTRIBUTIONS));
	});
});
