/**
 * The feature's catalogue row and the disabled toggles, written on a real SQLite database whose catalogue predates
 * the feature, and spelled for PostgreSQL and MySQL through runners that record each statement.
 */
// The core barrel boots the whole application graph; the migration calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { AUTOMATIONS_FEATURE_ROW } from '../../task-automations.features';
import { AUTOMATIONS_FEATURE_LOCK, SeedAutomationsFeature1791000032140 } from './1791000032140-SeedAutomationsFeature';

type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { COMMERCE_CATALOGUE }: Catalogue = jest.requireActual('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODE = 'FEATURE_AUTOMATIONS';
/** The MySQL lock of `gauzy_acme`, the database the recording runner answers. */
const MYSQL_LOCK = databaseScopedMysqlLockName(AUTOMATIONS_FEATURE_LOCK, 'gauzy_acme');

const migration = () => new SeedAutomationsFeature1791000032140();

/** A runner of a dialect without a server here, for an installation with one tenant and no row of the feature. */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: Array<{ sql: string; parameters: unknown[] }> = [];
	const query = async (sql: string, parameters: unknown[] = []) => {
		statements.push({ sql, parameters });
		if (sql.startsWith('SELECT DATABASE()')) {
			return [{ database: 'gauzy_acme' }];
		}
		if (sql.startsWith('SELECT GET_LOCK')) {
			return [{ acquired: 1 }];
		}
		if (/AS ["`]tenantId["`]/.test(sql)) {
			return [{ tenantId: 'acme' }];
		}
		return [];
	};
	const queryRunner = { connection: { options: { type } }, query } as unknown as QueryRunner;
	const inserts = () => statements.filter(({ sql }) => sql.startsWith('INSERT'));
	return { queryRunner, statements, inserts };
}

describe('SeedAutomationsFeature1791000032140', () => {
	it('writes the row the core feature catalogue holds for the feature, off by default', () => {
		const entry = COMMERCE_CATALOGUE.find((feature) => feature.code === CODE);

		expect(entry).toEqual({ ...AUTOMATIONS_FEATURE_ROW, defaultEnabled: false });
	});

	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;
		let queryRunner: QueryRunner;

		const rows = () =>
			dataSource.query(
				`SELECT "name", "code", "description", "image", "link", "status", "icon" FROM "feature" WHERE "code" = ?`,
				[CODE]
			);
		const toggles = () =>
			dataSource.query(
				`SELECT "fo"."tenantId", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" "f" ON "f"."id" = "fo"."featureId" WHERE "f"."code" = ? ORDER BY "fo"."tenantId", "fo"."isEnabled"`,
				[CODE]
			);
		const addFeature = () =>
			dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-automations', 'Automations', ?, 'Written by the seed.', 'settings/features')`,
				[CODE]
			);

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'automations-feature-seed-'));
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
				`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "code" varchar NOT NULL, "description" varchar NOT NULL, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar)`
			);
			await dataSource.query(
				`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1))`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
		});

		it('adds the row, and a disabled toggle for each live tenant', async () => {
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now'))`
			);

			await migration().up(queryRunner);

			expect(await rows()).toEqual([AUTOMATIONS_FEATURE_ROW]);
			expect(await toggles()).toEqual([
				{ tenantId: 'acme', organizationId: null, isEnabled: 0 },
				{ tenantId: 'bluebird', organizationId: null, isEnabled: 0 }
			]);
		});

		it('leaves the row and every tenant-wide choice made before it as they are', async () => {
			await addFeature();
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled") VALUES ('t1', 'acme', NULL, 'f-automations', 1), ('t2', 'bluebird', 'org-1', 'f-automations', 1)`
			);

			await migration().up(queryRunner);

			expect(await rows()).toEqual([expect.objectContaining({ description: 'Written by the seed.' })]);
			expect(await toggles()).toEqual([
				{ tenantId: 'acme', organizationId: null, isEnabled: 1 },
				{ tenantId: 'bluebird', organizationId: null, isEnabled: 0 },
				{ tenantId: 'bluebird', organizationId: 'org-1', isEnabled: 1 }
			]);
		});

		it('writes nothing when it runs a second time, nor on the way down', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await migration().up(queryRunner);
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);
			await migration().down(queryRunner);

			const written = query.mock.calls.filter(([sql]) => /^\s*(INSERT|UPDATE|DELETE)/i.test(String(sql)));
			expect(written).toEqual([]);
			expect(await toggles()).toHaveLength(1);
		});
	});

	it('waits on the lock first on PostgreSQL, then writes the row and a disabled toggle', async () => {
		const { queryRunner, statements, inserts } = recordingRunner('postgres');

		await migration().up(queryRunner);

		expect(statements[0]).toEqual({
			sql: 'SELECT pg_advisory_xact_lock(hashtext($1))',
			parameters: [AUTOMATIONS_FEATURE_LOCK]
		});
		const [row, toggle] = inserts();
		expect(row.sql).toBe(
			'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
		);
		expect(row.parameters).toContain(CODE);
		expect(toggle.sql).toBe(
			'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)'
		);
		expect(toggle.parameters.slice(1)).toEqual(['acme', row.parameters[0]]);
	});

	it('holds the lock of the database around both writes on MySQL', async () => {
		const { queryRunner, statements, inserts } = recordingRunner('mysql');

		await migration().up(queryRunner);

		const locks = statements.filter(({ sql }) => sql.includes('_LOCK('));
		expect(locks.map(({ parameters }) => parameters[0])).toEqual([MYSQL_LOCK, MYSQL_LOCK]);
		expect(statements.at(-1)?.sql).toBe('SELECT RELEASE_LOCK(?)');
		expect(inserts().map(({ sql }) => sql)).toEqual([
			'INSERT INTO `feature` (`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
			'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
		]);
	});
});
