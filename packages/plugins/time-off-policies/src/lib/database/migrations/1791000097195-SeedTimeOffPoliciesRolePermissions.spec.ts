/**
 * The time-off policies grant step on a real SQLite database, and its MySQL and PostgreSQL statements through a runner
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
import { TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS } from '../../time-off-policies.permissions';
import { TIME_OFF_POLICIES_MIGRATION_LOCK } from '../time-off-policies-migration-start';
import { SeedTimeOffPoliciesRolePermissions1791000097195 } from './1791000097195-SeedTimeOffPoliciesRolePermissions';

describe('SeedTimeOffPoliciesRolePermissions1791000097195', () => {
	const migration = () => new SeedTimeOffPoliciesRolePermissions1791000097195();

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
			expect(rows).toEqual(expectedGrantRows(TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS));
			expect(rows).toContainEqual({ roleId: 'acme-ADMIN', permission: 'TIME_OFF_ALLOCATE', enabled: 1 });
			expect(rows).not.toContainEqual({ roleId: 'acme-VIEWER', permission: 'TIME_OFF_REPORTS_VIEW', enabled: 1 });
		});

		it('leaves a grant an administrator switched off as it is', async () => {
			await database.switchOffAsAdministrator('acme-ADMIN', 'TIME_OFF_ENCASH');

			await migration().up(database.queryRunner);

			const rows = await database.grants();
			expect(rows).toContainEqual({
				roleId: 'acme-ADMIN',
				permission: 'TIME_OFF_ENCASH',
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

	it("on MySQL, reads and inserts under the time-off policies set's named lock for the database, released last", async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await migration().up(queryRunner);

		const lockName = databaseScopedMysqlLockName(TIME_OFF_POLICIES_MIGRATION_LOCK, RECORDED_MYSQL_DATABASE);
		expect(mysqlLockOf(statements)).toEqual({ taken: lockName, releasedLast: lockName, everyWriteHeld: true });
		expect(insertedGrants(statements)).toEqual(expectedAcmeGrants(TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS));
	});

	it("on PostgreSQL, serializes through the time-off policies set's advisory lock first", async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await migration().up(queryRunner);

		expect(statements[0]).toEqual(advisoryLockStatement(TIME_OFF_POLICIES_MIGRATION_LOCK));
		expect(insertedGrants(statements)).toEqual(expectedAcmeGrants(TIME_OFF_POLICIES_PERMISSION_CONTRIBUTIONS));
	});
});
