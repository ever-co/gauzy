/**
 * The owner deactivation setting stored off for the tenants that exist when the plugin is first loaded, on a real
 * SQLite database, and spelled for PostgreSQL and MySQL through runners that record each statement.
 */
// The core barrel boots the whole application graph; the migration calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { KeepOwnerDeactivationOffForExistingTenants1791000034190 } from './1791000034190-KeepOwnerDeactivationOffForExistingTenants';

const KEY = 'integration-hub.stopOnOwnerDeactivation';
const LOCK = 'gauzy-integration-hub:migrations';
/** The MySQL lock of `gauzy_acme`, the database the recording runner answers. */
const MYSQL_LOCK = databaseScopedMysqlLockName(LOCK, 'gauzy_acme');

interface IRecorded {
	sql: string;
	parameters: unknown[];
}

function isTenantQuery(sql: string): boolean {
	const postgres = sql.includes('AS "tenantId"');
	const mysql = sql.includes('AS `tenantId`');
	return postgres || mysql;
}

/** A runner of a dialect without a server here: it records each statement and answers the tenants given. */
function recordingRunner(type: 'postgres' | 'mysql', tenantIds: string[], insertError?: string) {
	const statements: IRecorded[] = [];
	const query = async (sql: string, parameters: unknown[] = []) => {
		statements.push({ sql, parameters });
		if (sql.startsWith('SELECT DATABASE()')) {
			return [{ database: 'gauzy_acme' }];
		}
		if (sql.startsWith('SELECT GET_LOCK')) {
			return [{ acquired: 1 }];
		}
		if (isTenantQuery(sql)) {
			return tenantIds.map((tenantId) => ({ tenantId }));
		}
		const failsInsert = sql.startsWith('INSERT') && Boolean(insertError);
		if (failsInsert) {
			throw new Error(insertError);
		}
		return [];
	};
	const queryRunner = { connection: { options: { type } }, query } as unknown as QueryRunner;
	return { queryRunner, statements };
}

function inserts(statements: IRecorded[]): IRecorded[] {
	return statements.filter((statement) => statement.sql.startsWith('INSERT'));
}

const migration = () => new KeepOwnerDeactivationOffForExistingTenants1791000034190();

describe('KeepOwnerDeactivationOffForExistingTenants1791000034190', () => {
	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;
		let queryRunner: QueryRunner;

		const values = () =>
			dataSource.query(
				`SELECT "tenantId", "organizationId", "scope", "value" FROM "tenant_setting" WHERE "name" = ? AND "deletedAt" IS NULL ORDER BY "tenantId", "organizationId"`,
				[KEY]
			);

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'integration-hub-owner-deactivation-'));
		});

		afterAll(() => rmSync(directory, { recursive: true, force: true }));

		beforeEach(async () => {
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: join(directory, `${randomUUID()}.sqlite3`),
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
			await dataSource.query(
				`CREATE TABLE "tenant_setting" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "channelId" varchar, "scope" varchar(16) NOT NULL DEFAULT ('TENANT'), "name" varchar NOT NULL, "value" varchar)`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
		});

		it('writes nothing on an installation without tenants, so every tenant made afterwards reads it on', async () => {
			await migration().up(queryRunner);

			expect(await values()).toEqual([]);
		});

		it('stores it off for each live tenant without a tenant-wide value, and keeps every value a tenant stored', async () => {
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now')), ('dune', NULL), ('ember', NULL)`
			);
			await dataSource.query(
				`INSERT INTO "tenant_setting" ("id", "tenantId", "organizationId", "scope", "name", "value", "deletedAt") VALUES ('b1', 'bluebird', NULL, 'TENANT', ?, 'true', NULL), ('d1', 'dune', 'org-1', 'ORGANIZATION', ?, 'true', NULL), ('e1', 'ember', NULL, 'TENANT', ?, 'true', datetime('now')), ('a1', 'acme', NULL, 'TENANT', 'fileStorageProvider', 'LOCAL', NULL)`,
				[KEY, KEY, KEY]
			);

			await migration().up(queryRunner);

			expect(await values()).toEqual([
				{ tenantId: 'acme', organizationId: null, scope: 'TENANT', value: 'false' },
				{ tenantId: 'bluebird', organizationId: null, scope: 'TENANT', value: 'true' },
				{ tenantId: 'dune', organizationId: null, scope: 'TENANT', value: 'false' },
				{ tenantId: 'dune', organizationId: 'org-1', scope: 'ORGANIZATION', value: 'true' },
				{ tenantId: 'ember', organizationId: null, scope: 'TENANT', value: 'false' }
			]);
			const others = await dataSource.query(`SELECT "id", "value" FROM "tenant_setting" WHERE "name" <> ?`, [
				KEY
			]);
			expect(others).toEqual([{ id: 'a1', value: 'LOCAL' }]);
		});

		it('writes nothing when it runs a second time', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await migration().up(queryRunner);
			const before = await values();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);

			const written = query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT'));
			expect(written).toEqual([]);
			expect(await values()).toEqual(before);
			expect(before).toHaveLength(2);
		});

		it('changes nothing on the way down, where an administrator may have changed the value since', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await migration().up(queryRunner);
			await dataSource.query(`UPDATE "tenant_setting" SET "value" = 'true' WHERE "name" = ?`, [KEY]);
			const before = await values();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().down();

			expect(query).not.toHaveBeenCalled();
			expect(await values()).toEqual(before);
		});
	});

	describe('on PostgreSQL', () => {
		it('takes the set lock first, then stores the value tenant-wide with numbered parameters', async () => {
			const { queryRunner, statements } = recordingRunner('postgres', ['acme']);

			await migration().up(queryRunner);

			expect(statements[0]).toEqual({ sql: 'SELECT pg_advisory_xact_lock(hashtext($1))', parameters: [LOCK] });
			const [value] = inserts(statements);
			expect(value.sql).toBe(
				'INSERT INTO "tenant_setting" ("id", "tenantId", "name", "value", "scope") VALUES ($1, $2, $3, $4, $5)'
			);
			expect(value.parameters.slice(1)).toEqual(['acme', KEY, 'false', 'TENANT']);
			const tenants = statements.find((statement) => isTenantQuery(statement.sql));
			expect(tenants.sql).toContain('"t"."deletedAt" IS NULL');
			expect(tenants.sql).toContain('"existing"."name" = $1');
			expect(tenants.sql).toContain('"existing"."organizationId" IS NULL AND "existing"."deletedAt" IS NULL');
			expect(tenants.parameters).toEqual([KEY]);
		});
	});

	describe('on MySQL', () => {
		it('holds the named lock around the values, taken first and released last', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', ['acme', 'bluebird']);

			await migration().up(queryRunner);

			expect(statements[0]).toEqual({ sql: 'SELECT DATABASE() AS `database`', parameters: [] });
			expect(statements[1]).toEqual({ sql: 'SELECT GET_LOCK(?, 120) AS `acquired`', parameters: [MYSQL_LOCK] });
			expect(statements[statements.length - 1]).toEqual({
				sql: 'SELECT RELEASE_LOCK(?)',
				parameters: [MYSQL_LOCK]
			});
			expect(inserts(statements).map((statement) => statement.sql)).toEqual([
				'INSERT INTO `tenant_setting` (`id`, `tenantId`, `name`, `value`, `scope`) VALUES (?, ?, ?, ?, ?)',
				'INSERT INTO `tenant_setting` (`id`, `tenantId`, `name`, `value`, `scope`) VALUES (?, ?, ?, ?, ?)'
			]);
		});

		it('releases the named lock when a write fails', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', ['acme'], 'disk full');

			await expect(migration().up(queryRunner)).rejects.toThrow('disk full');

			expect(statements[statements.length - 1]).toEqual({
				sql: 'SELECT RELEASE_LOCK(?)',
				parameters: [MYSQL_LOCK]
			});
		});
	});
});
