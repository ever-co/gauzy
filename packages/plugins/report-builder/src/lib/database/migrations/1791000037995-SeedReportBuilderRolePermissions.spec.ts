/**
 * The report builder's default grants for the roles of existing tenants, on a real SQLite database, and the MySQL and
 * PostgreSQL statements through a runner that records them.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { reportBuilderMysqlLockName } from '../report-builder-mysql-lock';
import {
	REPORT_BUILDER_ROLE_GRANTS,
	SeedReportBuilderRolePermissions1791000037995
} from './1791000037995-SeedReportBuilderRolePermissions';

const VIEW = 'REPORT_DEFINITION_VIEW';
const CREATE = 'REPORT_DEFINITION_CREATE';
const SHARE = 'REPORT_DEFINITION_SHARE';
const MANAGE = 'REPORT_DEFINITION_MANAGE';
const MEASURES = 'REPORT_MEASURE_MANAGE';
const SCHEDULES = 'REPORT_SCHEDULE_MANAGE';
const EXTERNAL = 'REPORT_SCHEDULE_EXTERNAL';
const EXPORT = 'REPORT_EXPORT';
const RUN_ADMIN = 'REPORT_RUN_ADMIN';
const DASHBOARDS = 'DASHBOARD_SHARE';

/** The default grants the plan gives each role: outside recipients to none. */
const PLAN_GRANTS: Record<string, string[]> = {
	SUPER_ADMIN: [VIEW, CREATE, SHARE, MANAGE, MEASURES, SCHEDULES, EXPORT, RUN_ADMIN, DASHBOARDS],
	ADMIN: [VIEW, CREATE, SHARE, MANAGE, MEASURES, SCHEDULES, EXPORT, RUN_ADMIN, DASHBOARDS],
	MANAGER: [VIEW, CREATE, SHARE, SCHEDULES, EXPORT, DASHBOARDS],
	EMPLOYEE: [VIEW, CREATE, EXPORT],
	DATA_ENTRY: [VIEW],
	VIEWER: [VIEW]
};

const ROLE_NAMES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EMPLOYEE', 'DATA_ENTRY', 'VIEWER', 'CANDIDATE', 'INTERVIEWER'];
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';

interface IGrant {
	roleId: string;
	permission: string;
	enabled: number;
}

/** The grants each role of `tenant` should hold, as rows. */
function plannedRowsOf(tenant: string): IGrant[] {
	return Object.entries(PLAN_GRANTS).flatMap(([role, permissions]) =>
		permissions.map((permission) => ({ roleId: `${tenant}-${role}`, permission, enabled: 1 }))
	);
}

function byRoleAndPermission(left: IGrant, right: IGrant): number {
	return `${left.roleId}|${left.permission}`.localeCompare(`${right.roleId}|${right.permission}`);
}

describe('SeedReportBuilderRolePermissions1791000037995', () => {
	it("grants each role what the plan's defaults give it, and outside recipients to no role", () => {
		const sorted = (grants: Readonly<Record<string, readonly string[]>>) =>
			Object.fromEntries(Object.entries(grants).map(([role, permissions]) => [role, [...permissions].sort()]));

		expect(sorted(REPORT_BUILDER_ROLE_GRANTS)).toEqual(sorted(PLAN_GRANTS));
		expect(Object.values(REPORT_BUILDER_ROLE_GRANTS).flat()).not.toContain(EXTERNAL);
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;
		const migration = () => new SeedReportBuilderRolePermissions1791000037995();

		const grants = async (): Promise<IGrant[]> => {
			const rows: IGrant[] = await dataSource.query(
				`SELECT "roleId", "permission", "enabled" FROM "role_permission" WHERE "permission" LIKE 'REPORT_%' OR "permission" = 'DASHBOARD_SHARE'`
			);
			return rows.sort(byRoleAndPermission);
		};
		const addRoles = async (tenant: string) => {
			for (const name of ROLE_NAMES) {
				await dataSource.query(`INSERT INTO "role" ("id", "tenantId", "name") VALUES (?, ?, ?)`, [
					`${tenant}-${name}`,
					tenant,
					name
				]);
			}
		};

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-report-builder-grants-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
			);
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: dbPath,
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query(
				`CREATE TABLE "role" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "name" varchar NOT NULL, "deletedAt" datetime)`
			);
			await dataSource.query(
				`CREATE TABLE "role_permission" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "roleId" varchar NOT NULL, "permission" varchar NOT NULL, "enabled" boolean NOT NULL DEFAULT (0), "createdByUserId" varchar, "updatedByUserId" varchar, "deletedAt" datetime)`
			);
			await dataSource.query(
				`CREATE UNIQUE INDEX "IDX_role_permission_unique" ON "role_permission" ("tenantId", "roleId", "permission")`
			);
			await addRoles('acme');
			await addRoles('globex');
			await dataSource.query(
				`INSERT INTO "role" ("id", "tenantId", "name", "deletedAt") VALUES ('globex-old-ADMIN', 'globex', 'ADMIN', datetime('now')), ('system-ADMIN', NULL, 'ADMIN', NULL)`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner?.release();
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			fs.rmSync(dbPath, { force: true });
		});

		it('switches the planned grants on for every live role of every tenant, and outside recipients for none', async () => {
			await migration().up(queryRunner);

			const expected = [...plannedRowsOf('acme'), ...plannedRowsOf('globex')].sort(byRoleAndPermission);
			expect(await grants()).toEqual(expected);
			expect((await grants()).some((row) => row.permission === EXTERNAL)).toBe(false);
		});

		it('leaves every grant a tenant holds as it is, whether or not a user is named on it', async () => {
			await dataSource.query(
				`INSERT INTO "role_permission" ("id", "tenantId", "roleId", "permission", "enabled", "updatedByUserId", "deletedAt") VALUES
					('undecided', 'acme', 'acme-EMPLOYEE', '${VIEW}', 0, NULL, NULL),
					('decided', 'acme', 'acme-MANAGER', '${EXPORT}', 0, '${MARIE}', NULL),
					('withdrawn', 'globex', 'globex-VIEWER', '${VIEW}', 0, NULL, datetime('now')),
					('outside', 'acme', 'acme-ADMIN', '${EXTERNAL}', 1, '${MARIE}', NULL)`
			);

			await migration().up(queryRunner);

			const rows = await grants();
			expect(rows).toContainEqual({ roleId: 'acme-EMPLOYEE', permission: VIEW, enabled: 0 });
			expect(rows).toContainEqual({ roleId: 'acme-MANAGER', permission: EXPORT, enabled: 0 });
			expect(rows).toContainEqual({ roleId: 'globex-VIEWER', permission: VIEW, enabled: 0 });
			expect(rows).toContainEqual({ roleId: 'acme-ADMIN', permission: EXTERNAL, enabled: 1 });
			const planned = plannedRowsOf('acme').length + plannedRowsOf('globex').length;
			expect(rows).toHaveLength(planned + 1);
		});

		it.each([
			[
				'switches it off under their name',
				`UPDATE "role_permission" SET "enabled" = 0, "updatedByUserId" = '${MARIE}' WHERE "id" = 'undecided'`
			],
			['withdraws it', `UPDATE "role_permission" SET "deletedAt" = datetime('now') WHERE "id" = 'undecided'`]
		])(
			'leaves an undecided grant off when an administrator %s between the read and the write',
			async (_decision, decide) => {
				await dataSource.query(
					`INSERT INTO "role_permission" ("id", "tenantId", "roleId", "permission", "enabled") VALUES ('undecided', 'acme', 'acme-EMPLOYEE', '${VIEW}', 0)`
				);
				const run = queryRunner.query.bind(queryRunner);
				jest.spyOn(queryRunner, 'query').mockImplementation((async (sql: string, parameters?: unknown[]) => {
					if (sql.startsWith('UPDATE')) {
						await run(decide);
					}
					return run(sql, parameters);
				}) as never);

				await migration().up(queryRunner);

				expect(
					await dataSource.query(`SELECT "enabled" FROM "role_permission" WHERE "id" = 'undecided'`)
				).toEqual([{ enabled: 0 }]);
			}
		);

		it('writes nothing when it runs again, and changes nothing when it is reverted', async () => {
			await migration().up(queryRunner);
			const once = await grants();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);
			await migration().down();

			const writes = query.mock.calls.filter(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(String(sql)));
			expect(writes).toEqual([]);
			expect(await grants()).toEqual(once);
		});

		it('inserts many rows per statement, so thousands of tenants take hundreds of statements', async () => {
			for (let index = 0; index < 30; index++) {
				await addRoles(`tenant-${index}`);
			}
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);

			const inserts = query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT'));
			const rows = (await grants()).length;
			expect(rows).toBe(32 * plannedRowsOf('acme').length);
			expect(inserts).toHaveLength(Math.ceil(rows / 200));
		});
	});

	/** A runner for a dialect this machine has no server for: it records each statement and answers what it is told. */
	function recordingRunner(type: 'postgres' | 'mysql', options: { acquired?: number } = {}) {
		const statements: Array<{ sql: string; parameters: unknown[] }> = [];
		const queryRunner = {
			connection: { options: { type } },
			query: async (sql: string, parameters: unknown[] = []) => {
				statements.push({ sql, parameters });
				if (sql.includes('DATABASE()')) {
					return [{ database: 'gauzy_acme' }];
				}
				if (sql.includes('GET_LOCK')) {
					return [{ acquired: options.acquired ?? 1 }];
				}
				if (/FROM [`"]role[`"]/.test(sql)) {
					return [{ id: 'acme-VIEWER', tenantId: 'acme', name: 'VIEWER' }];
				}
				return [];
			}
		} as unknown as QueryRunner;
		return { queryRunner, statements };
	}

	describe('on MySQL', () => {
		it('reads and inserts under a named lock scoped to the database, released last', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await new SeedReportBuilderRolePermissions1791000037995().up(queryRunner);

			const lockName = reportBuilderMysqlLockName('gauzy_acme');
			const sql = statements.map((statement) => statement.sql);
			const getLock = sql.findIndex((text) => text.includes('GET_LOCK'));
			const releaseLock = sql.findIndex((text) => text.includes('RELEASE_LOCK'));
			expect(sql[0]).toBe('SELECT DATABASE() AS `database`');
			expect(statements[getLock].parameters[0]).toBe(lockName);
			expect(statements[releaseLock].parameters).toEqual([lockName]);
			expect(releaseLock).toBe(sql.length - 1);
			const inserts = statements.filter((statement) => statement.sql.startsWith('INSERT'));
			expect(inserts.map((statement) => statement.sql)).toEqual([
				'INSERT INTO `role_permission` (`id`, `tenantId`, `roleId`, `permission`, `enabled`) VALUES (?, ?, ?, ?, 1) ON DUPLICATE KEY UPDATE `id` = `id`'
			]);
			expect(inserts[0].parameters.slice(1)).toEqual(['acme', 'acme-VIEWER', VIEW]);
			expect(sql.indexOf(inserts[0].sql)).toBeGreaterThan(getLock);
		});

		it('writes nothing when another process keeps the lock', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', { acquired: 0 });

			await expect(new SeedReportBuilderRolePermissions1791000037995().up(queryRunner)).rejects.toThrow(
				/Could not acquire the MySQL migration lock/
			);
			expect(statements.some((statement) => statement.sql.startsWith('INSERT'))).toBe(false);
		});
	});

	describe('on PostgreSQL', () => {
		it("serializes through the set's advisory lock, with no named lock, and writes PostgreSQL parameters", async () => {
			const { queryRunner, statements } = recordingRunner('postgres');

			await new SeedReportBuilderRolePermissions1791000037995().up(queryRunner);

			expect(statements[0]).toEqual({
				sql: 'SELECT pg_advisory_xact_lock(hashtext($1))',
				parameters: ['gauzy-report-builder:migrations']
			});
			expect(statements.some((statement) => statement.sql.includes('GET_LOCK'))).toBe(false);
			expect(statements.filter((statement) => statement.sql.startsWith('INSERT')).map((s) => s.sql)).toEqual([
				'INSERT INTO "role_permission" ("id", "tenantId", "roleId", "permission", "enabled") VALUES ($1, $2, $3, $4, true) ON CONFLICT ("tenantId", "roleId", "permission") DO NOTHING'
			]);
		});
	});
});
