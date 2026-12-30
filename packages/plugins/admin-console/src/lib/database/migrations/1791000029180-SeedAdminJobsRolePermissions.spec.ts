/**
 * The jobs grants for the super admins of existing tenants, on a real SQLite database, and the MySQL and PostgreSQL
 * statements through a runner that records them.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { adminConsoleMysqlLockName } from '../admin-console-migration-lock';
import {
	ADMIN_JOBS_ROLE_GRANTS,
	SeedAdminJobsRolePermissions1791000029180
} from './1791000029180-SeedAdminJobsRolePermissions';

const ACME = 'acme';
const GLOBEX = 'globex';
const JOBS_VIEW = 'ADMIN_JOBS_VIEW';
const JOBS_MANAGE = 'ADMIN_JOBS_MANAGE';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';

/** The two rows the super admin of Acme receives, written in one statement: id, tenant, role and key each. */
const BOTH_GRANTS_OF_ACME_SUPER_ADMIN = [
	expect.any(String),
	ACME,
	'acme-super',
	JOBS_VIEW,
	expect.any(String),
	ACME,
	'acme-super',
	JOBS_MANAGE
];

interface IGrant {
	roleId: string;
	permission: string;
	enabled: number;
}

describe('SeedAdminJobsRolePermissions1791000029180', () => {
	it('grants the jobs keys to the super admin role only', () => {
		expect(ADMIN_JOBS_ROLE_GRANTS).toEqual({ SUPER_ADMIN: [JOBS_VIEW, JOBS_MANAGE] });
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;

		const grants = async (): Promise<IGrant[]> =>
			dataSource.query(
				`SELECT "roleId", "permission", "enabled" FROM "role_permission" WHERE "permission" LIKE 'ADMIN_JOBS_%' ORDER BY "roleId", "permission"`
			);

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-admin-jobs-grants-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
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
			await dataSource.query(
				`INSERT INTO "role" ("id", "tenantId", "name", "deletedAt") VALUES
					('acme-super', '${ACME}', 'SUPER_ADMIN', NULL),
					('acme-admin', '${ACME}', 'ADMIN', NULL),
					('acme-employee', '${ACME}', 'EMPLOYEE', NULL),
					('globex-super', '${GLOBEX}', 'SUPER_ADMIN', NULL),
					('globex-old-super', '${GLOBEX}', 'SUPER_ADMIN', '2026-01-01 00:00:00')`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
			fs.rmSync(dbPath, { force: true });
		});

		it("switches both keys on for every live tenant's super admin role, and for no other role", async () => {
			await new SeedAdminJobsRolePermissions1791000029180().up(queryRunner);

			expect(await grants()).toEqual([
				{ roleId: 'acme-super', permission: JOBS_MANAGE, enabled: 1 },
				{ roleId: 'acme-super', permission: JOBS_VIEW, enabled: 1 },
				{ roleId: 'globex-super', permission: JOBS_MANAGE, enabled: 1 },
				{ roleId: 'globex-super', permission: JOBS_VIEW, enabled: 1 }
			]);
		});

		it('leaves a switched-off grant as it is, whether or not a user is named on it', async () => {
			await dataSource.query(
				`INSERT INTO "role_permission" ("id", "tenantId", "roleId", "permission", "enabled", "updatedByUserId") VALUES
					('undecided', '${ACME}', 'acme-super', '${JOBS_VIEW}', 0, NULL),
					('decided', '${GLOBEX}', 'globex-super', '${JOBS_MANAGE}', 0, '${MARIE}')`
			);

			await new SeedAdminJobsRolePermissions1791000029180().up(queryRunner);

			const rows = await grants();
			expect(rows).toHaveLength(4);
			expect(rows).toContainEqual({ roleId: 'acme-super', permission: JOBS_VIEW, enabled: 0 });
			expect(rows).toContainEqual({ roleId: 'globex-super', permission: JOBS_MANAGE, enabled: 0 });
		});

		it('changes nothing when it runs again, nor when it is reverted', async () => {
			const migration = new SeedAdminJobsRolePermissions1791000029180();
			await migration.up(queryRunner);
			const once = await grants();

			await migration.up(queryRunner);
			await migration.down();

			expect(await grants()).toEqual(once);
		});
	});

	/** A runner for a dialect this machine has no server for: it records each statement and answers what it is told. */
	function recordingRunner(type: 'postgres' | 'mysql', options: { database?: string; acquired?: number } = {}) {
		const statements: string[] = [];
		const parameters: unknown[][] = [];
		const queryRunner = {
			connection: { options: { type } },
			query: async (sql: string, values: unknown[] = []) => {
				statements.push(sql);
				parameters.push(values);
				if (sql.includes('DATABASE()')) {
					return [{ database: options.database ?? 'gauzy_acme' }];
				}
				if (sql.includes('GET_LOCK')) {
					return [{ acquired: options.acquired ?? 1 }];
				}
				if (sql.includes('FROM `role`') || sql.includes('FROM "role"')) {
					return [{ id: 'acme-super', tenantId: ACME, name: 'SUPER_ADMIN' }];
				}
				return [];
			}
		} as unknown as QueryRunner;
		return { queryRunner, statements, parameters };
	}

	describe('on MySQL', () => {
		it('reads and inserts under a named lock scoped to the database, released at the end', async () => {
			const { queryRunner, statements, parameters } = recordingRunner('mysql');

			await new SeedAdminJobsRolePermissions1791000029180().up(queryRunner);

			const lockName = adminConsoleMysqlLockName('gauzy_acme');
			const getLock = statements.findIndex((sql) => sql.includes('GET_LOCK'));
			const releaseLock = statements.findIndex((sql) => sql.includes('RELEASE_LOCK'));
			const inserts = statements
				.map((sql, index) => ({ sql, index }))
				.filter((statement) => statement.sql.startsWith('INSERT INTO `role_permission`'));
			expect(statements[0]).toBe('SELECT DATABASE() AS `database`');
			expect(parameters[getLock][0]).toBe(lockName);
			expect(parameters[releaseLock]).toEqual([lockName]);
			expect(releaseLock).toBe(statements.length - 1);
			expect(inserts).toHaveLength(1);
			expect(parameters[inserts[0].index]).toEqual(BOTH_GRANTS_OF_ACME_SUPER_ADMIN);
			expect(inserts.every((statement) => statement.index > getLock && statement.index < releaseLock)).toBe(true);
		});

		it('names the lock after the database, under 64 characters, so two databases never wait for each other', () => {
			const acme = adminConsoleMysqlLockName('gauzy_acme');
			const globex = adminConsoleMysqlLockName('gauzy_globex');
			const digest = createHash('sha256').update('gauzy_acme').digest('hex');

			expect(acme).toBe(`gauzy-admin-console:migrations:${digest.slice(0, 32)}`);
			expect(acme.length).toBeLessThan(64);
			expect(globex).not.toBe(acme);
		});

		it('writes nothing when the lock is not obtained', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', { acquired: 0 });

			await expect(new SeedAdminJobsRolePermissions1791000029180().up(queryRunner)).rejects.toThrow(
				/Could not acquire the MySQL migration lock/
			);
			expect(statements.some((sql) => sql.startsWith('INSERT'))).toBe(false);
		});
	});

	describe('on PostgreSQL', () => {
		it("serializes through the console's advisory lock, with no named lock", async () => {
			const { queryRunner, statements, parameters } = recordingRunner('postgres');

			await new SeedAdminJobsRolePermissions1791000029180().up(queryRunner);

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			expect(parameters[0]).toEqual(['gauzy-admin-console:migrations']);
			expect(statements.some((sql) => sql.includes('GET_LOCK'))).toBe(false);
			const inserts = statements
				.map((sql, index) => ({ sql, index }))
				.filter((statement) => statement.sql.startsWith('INSERT INTO "role_permission"'));
			expect(inserts).toHaveLength(1);
			expect(parameters[inserts[0].index]).toEqual(BOTH_GRANTS_OF_ACME_SUPER_ADMIN);
		});
	});
});
