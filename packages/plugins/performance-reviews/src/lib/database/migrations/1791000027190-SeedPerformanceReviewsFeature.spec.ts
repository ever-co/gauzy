/**
 * The feature's catalogue row and the disabled toggles, written on a real SQLite database whose catalogue predates
 * the plugin, and spelled for PostgreSQL and MySQL through runners that record each statement.
 */
// The core barrel boots the whole application graph; the migration calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName } from '@gauzy/core';
import { PERFORMANCE_REVIEWS_FEATURE_ROW } from '../../performance-reviews.features';
import { SeedPerformanceReviewsFeature1791000027190 } from './1791000027190-SeedPerformanceReviewsFeature';

type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { COMMERCE_CATALOGUE } = jest.requireActual<Catalogue>('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODE = 'FEATURE_PERFORMANCE_REVIEWS';
const LOCK = 'gauzy-performance-reviews:migrations';
/** The MySQL lock of `gauzy_acme`, the database the recording runner answers. */
const MYSQL_LOCK = databaseScopedMysqlLockName(LOCK, 'gauzy_acme');

interface IRecorded {
	sql: string;
	parameters: unknown[];
}

interface IRunnerScript {
	/** The answers of the probes of the catalogue row, in turn: true when the row is found. */
	found: boolean[];
	tenantIds: string[];
	/** The error the catalogue insert fails with, if any. */
	insertError?: string;
	/** What `GET_LOCK` answers on MySQL. */
	acquired?: number;
}

/** A runner of a dialect without a server here: it records each statement and answers as the script says. */
function recordingRunner(type: 'postgres' | 'mysql', script: IRunnerScript) {
	const statements: IRecorded[] = [];
	const answers = [...script.found];
	const query = async (sql: string, parameters: unknown[] = []) => {
		statements.push({ sql, parameters });
		if (sql.startsWith('SELECT DATABASE()')) {
			return [{ database: 'gauzy_acme' }];
		}
		if (sql.startsWith('SELECT GET_LOCK')) {
			return [{ acquired: script.acquired ?? 1 }];
		}
		if (sql.includes('AS "tenantId"') || sql.includes('AS `tenantId`')) {
			return script.tenantIds.map((tenantId) => ({ tenantId }));
		}
		if (sql.startsWith('SELECT "id"') || sql.startsWith('SELECT `id`')) {
			const isFound = answers.shift() === true;
			if (isFound) {
				return [{ id: 'feature-1' }];
			}
			return [];
		}
		const isCatalogueInsert = sql.startsWith('INSERT INTO "feature" ') || sql.startsWith('INSERT INTO `feature` ');
		if (isCatalogueInsert && script.insertError) {
			throw new Error(script.insertError);
		}
		return [];
	};
	const queryRunner = { connection: { options: { type } }, query } as unknown as QueryRunner;
	return { queryRunner, statements };
}

function inserts(statements: IRecorded[]): IRecorded[] {
	return statements.filter((statement) => statement.sql.startsWith('INSERT'));
}

const migration = () => new SeedPerformanceReviewsFeature1791000027190();

describe('SeedPerformanceReviewsFeature1791000027190', () => {
	it('writes the row the core feature catalogue holds for the feature, off by default', () => {
		const entry = COMMERCE_CATALOGUE.find((feature) => feature.code === CODE);
		const { defaultEnabled, ...row } = entry;

		expect(row).toEqual(PERFORMANCE_REVIEWS_FEATURE_ROW);
		expect(defaultEnabled).toBe(false);
	});

	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;
		let queryRunner: QueryRunner;

		const features = () =>
			dataSource.query(
				`SELECT "id", "name", "code", "description", "image", "link", "status", "icon" FROM "feature" ORDER BY "code"`
			);
		const toggles = () =>
			dataSource.query(
				`SELECT "fo"."tenantId", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" "f" ON "f"."id" = "fo"."featureId" WHERE "f"."code" = ? ORDER BY "fo"."tenantId", "fo"."isEnabled"`,
				[CODE]
			);
		const addFeatureRow = (description: string) =>
			dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-performance', 'Performance reviews', ?, ?, 'pages/goals')`,
				[CODE, description]
			);

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'performance-reviews-feature-seed-'));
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
				`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "name" varchar NOT NULL, "code" varchar NOT NULL, "description" varchar NOT NULL, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, "isPaid" boolean NOT NULL DEFAULT (0))`
			);
			await dataSource.query(
				`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1))`
			);
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-search', 'Global search', 'FEATURE_SEARCH', 'The search endpoints.', 'pages/search')`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
		});

		it('adds the row beside the existing catalogue, and no toggle on an installation without tenants', async () => {
			await migration().up(queryRunner);

			const rows = await features();
			expect(rows.map((row: { code: string }) => row.code)).toEqual([CODE, 'FEATURE_SEARCH']);
			const { id, ...written } = rows[0];
			expect(id).toMatch(/^[0-9a-f-]{36}$/);
			expect(written).toEqual(PERFORMANCE_REVIEWS_FEATURE_ROW);
			expect(await toggles()).toEqual([]);
		});

		it('disables the feature for each live tenant without a live tenant-wide toggle, and keeps every other toggle', async () => {
			await addFeatureRow('Written by the seed.');
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now')), ('dune', NULL), ('ember', NULL)`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES ('g1', 'bluebird', NULL, 'f-performance', 1, NULL), ('u1', 'dune', 'org-1', 'f-performance', 1, NULL), ('w1', 'ember', NULL, 'f-performance', 1, datetime('now')), ('a1', 'acme', NULL, 'f-search', 1, NULL)`
			);

			await migration().up(queryRunner);

			expect(await toggles()).toEqual([
				{ tenantId: 'acme', organizationId: null, isEnabled: 0 },
				{ tenantId: 'bluebird', organizationId: null, isEnabled: 1 },
				{ tenantId: 'dune', organizationId: null, isEnabled: 0 },
				{ tenantId: 'dune', organizationId: 'org-1', isEnabled: 1 },
				{ tenantId: 'ember', organizationId: null, isEnabled: 0 },
				{ tenantId: 'ember', organizationId: null, isEnabled: 1 }
			]);
		});

		it('writes nothing when it runs a second time', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await migration().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await toggles();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);

			const written = query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT'));
			expect(written).toEqual([]);
			expect(await features()).toEqual(rowsBefore);
			expect(await toggles()).toEqual(togglesBefore);
			expect(togglesBefore).toHaveLength(2);
		});

		it('leaves a row the fresh-install seed wrote as it is', async () => {
			await addFeatureRow('Written by the seed.');

			await migration().up(queryRunner);

			const ownRows = (await features()).filter((row: { code: string }) => row.code === CODE);
			expect(ownRows).toEqual([
				expect.objectContaining({ id: 'f-performance', description: 'Written by the seed.' })
			]);
		});

		it('changes nothing on the way down, where the core seed wrote the row and administrators set the toggles', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await addFeatureRow('Written by the seed.');
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ('seeded', 'acme', 'f-performance', 0), ('switched-on', 'bluebird', 'f-performance', 1)`
			);
			await migration().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await toggles();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().down();

			expect(query).not.toHaveBeenCalled();
			expect(await features()).toEqual(rowsBefore);
			expect(await toggles()).toEqual(togglesBefore);
			expect(togglesBefore).toHaveLength(2);
		});
	});

	describe('on PostgreSQL', () => {
		it('takes the set lock first, then writes the row and a disabled toggle with numbered parameters', async () => {
			const { queryRunner, statements } = recordingRunner('postgres', {
				found: [false, true],
				tenantIds: ['acme']
			});

			await migration().up(queryRunner);

			expect(statements[0]).toEqual({ sql: 'SELECT pg_advisory_xact_lock(hashtext($1))', parameters: [LOCK] });
			const [row, toggle] = inserts(statements);
			expect(row.sql).toBe(
				'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
			);
			expect(row.parameters.slice(1)).toEqual([
				'Performance reviews',
				CODE,
				PERFORMANCE_REVIEWS_FEATURE_ROW.description,
				null,
				'pages/goals',
				'info',
				'award-outline'
			]);
			expect(toggle.sql).toBe(
				'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)'
			);
			expect(toggle.parameters.slice(1)).toEqual(['acme', 'feature-1']);
			const tenants = statements.find((statement) => statement.sql.includes('AS "tenantId"'));
			expect(tenants.sql).toContain('"t"."deletedAt" IS NULL');
			expect(tenants.sql).toContain('"fo"."organizationId" IS NULL AND "fo"."deletedAt" IS NULL');
		});

		it('rejects with the error of a failed insert and sends nothing after it into the aborted transaction', async () => {
			const { queryRunner, statements } = recordingRunner('postgres', {
				found: [false, true],
				tenantIds: ['acme'],
				insertError: 'duplicate key value violates unique constraint'
			});

			await expect(migration().up(queryRunner)).rejects.toThrow('duplicate key value violates unique constraint');

			expect(statements[statements.length - 1].sql).toMatch(/^INSERT INTO "feature" /);
		});
	});

	describe('on MySQL', () => {
		it('holds the named lock around the row and the toggles, taken first and released last', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', { found: [false, true], tenantIds: ['acme'] });

			await migration().up(queryRunner);

			expect(statements[0]).toEqual({ sql: 'SELECT DATABASE() AS `database`', parameters: [] });
			expect(statements[1]).toEqual({
				sql: 'SELECT GET_LOCK(?, ?) AS `acquired`',
				parameters: [MYSQL_LOCK, 120]
			});
			expect(statements[statements.length - 1]).toEqual({
				sql: 'SELECT RELEASE_LOCK(?)',
				parameters: [MYSQL_LOCK]
			});
			expect(inserts(statements).map((statement) => statement.sql)).toEqual([
				'INSERT INTO `feature` (`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
			]);
			expect(statements.filter((statement) => statement.sql.includes('_LOCK('))).toHaveLength(2);
		});

		it('releases the named lock when the seed fails', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', {
				found: [false, false],
				tenantIds: [],
				insertError: 'disk full'
			});

			await expect(migration().up(queryRunner)).rejects.toThrow('disk full');

			expect(statements[1].sql).toBe('SELECT GET_LOCK(?, ?) AS `acquired`');
			expect(statements[statements.length - 1]).toEqual({
				sql: 'SELECT RELEASE_LOCK(?)',
				parameters: [MYSQL_LOCK]
			});
		});

		it('writes nothing when the named lock cannot be taken', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', {
				acquired: 0,
				found: [false],
				tenantIds: ['acme']
			});

			await expect(migration().up(queryRunner)).rejects.toThrow(
				`Could not acquire the MySQL migration lock ${MYSQL_LOCK}.`
			);

			expect(statements.map((statement) => statement.sql)).toEqual([
				'SELECT DATABASE() AS `database`',
				'SELECT GET_LOCK(?, ?) AS `acquired`'
			]);
		});
	});
});
