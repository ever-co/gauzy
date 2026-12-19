/**
 * The inventory grant step on a real SQLite database, and its MySQL and PostgreSQL statements through a runner that records
 * them.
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
	MARIE_USER_ID,
	mysqlLockOf,
	openRoleGrantDatabase,
	RECORDED_MYSQL_DATABASE,
	recordingRunner
} from '@gauzy/core/src/lib/database/testing/role-grant-step';
import { INVENTORY_PERMISSIONS } from '../inventory.permissions';
import { INVENTORY_MIGRATIONS_LOCK } from './migrations/1791000085100-EnableInventoryForActiveTenants';
import { SeedInventoryRolePermissions1791000085105 } from './migrations/1791000085105-SeedInventoryRolePermissions';

describe('SeedInventoryRolePermissions1791000085105', () => {
	const migration = () => new SeedInventoryRolePermissions1791000085105();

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
			expect(rows).toEqual(expectedGrantRows(INVENTORY_PERMISSIONS));
			expect(rows).toContainEqual({ roleId: 'acme-DATA_ENTRY', permission: 'STOCK_TRANSFER_VIEW', enabled: 1 });
			expect(rows).not.toContainEqual({ roleId: 'acme-EMPLOYEE', permission: 'STOCK_EDIT', enabled: 1 });
		});

		it('leaves a grant an administrator switched off as it is', async () => {
			await database.switchOffAsAdministrator('acme-MANAGER', 'STOCK_EDIT');

			await migration().up(database.queryRunner);

			const rows = await database.grants();
			expect(rows).toContainEqual({ roleId: 'acme-MANAGER', permission: 'STOCK_EDIT', enabled: 0 });
		});

		it("switches on a manager's stock view that signing the tenant up wrote switched off under its creator's name", async () => {
			await database.writeOffAsSignUp('acme-MANAGER', 'STOCK_VIEW');

			await migration().up(database.queryRunner);

			expect(await database.grants()).toEqual(expectedGrantRows(INVENTORY_PERMISSIONS));
		});

		it("switches on a manager's stock view that the permission reload wrote switched off under no name", async () => {
			await database.writeOffAsReload('acme-MANAGER', 'STOCK_VIEW');

			await migration().up(database.queryRunner);

			expect(await database.grants()).toEqual(expectedGrantRows(INVENTORY_PERMISSIONS));
		});

		it("leaves off a manager's stock view an administrator deleted and created again switched off", async () => {
			await database.recreateOffAsAdministrator('acme-MANAGER', 'STOCK_VIEW');

			await migration().up(database.queryRunner);

			const rows = await database.grants();
			expect(rows).toContainEqual({ roleId: 'acme-MANAGER', permission: 'STOCK_VIEW', enabled: 0 });
		});

		it('leaves a grant an administrator switched off as it is once their account is deleted', async () => {
			await database.switchOffAsAdministrator('acme-MANAGER', 'STOCK_VIEW');
			await database.forgetUser(MARIE_USER_ID);

			await migration().up(database.queryRunner);

			const rows = await database.grants();
			expect(rows).toContainEqual({ roleId: 'acme-MANAGER', permission: 'STOCK_VIEW', enabled: 0 });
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

	it("on MySQL, reads and inserts under the inventory set's named lock for the database, released last", async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await migration().up(queryRunner);

		const lockName = databaseScopedMysqlLockName(INVENTORY_MIGRATIONS_LOCK, RECORDED_MYSQL_DATABASE);
		expect(mysqlLockOf(statements)).toEqual({ taken: lockName, releasedLast: lockName, everyWriteHeld: true });
		expect(insertedGrants(statements)).toEqual(expectedAcmeGrants(INVENTORY_PERMISSIONS));
	});

	it("on PostgreSQL, serializes through the inventory set's advisory lock first", async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await migration().up(queryRunner);

		expect(statements[0]).toEqual(advisoryLockStatement(INVENTORY_MIGRATIONS_LOCK));
		expect(insertedGrants(statements)).toEqual(expectedAcmeGrants(INVENTORY_PERMISSIONS));
	});
});
