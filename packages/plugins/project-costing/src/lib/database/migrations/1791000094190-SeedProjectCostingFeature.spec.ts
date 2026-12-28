/**
 * The catalogue row of project costing and its disabled toggles, written on a real SQLite database whose catalogue
 * predates the feature, and spelled for PostgreSQL and MySQL through a runner that records each statement.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { DataSource, QueryRunner } from 'typeorm';
import { PROJECT_COSTING_FEATURE_ROW } from '../../project-costing.features';
import { SeedProjectCostingFeature1791000094190 } from './1791000094190-SeedProjectCostingFeature';

type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { COMMERCE_CATALOGUE } = jest.requireActual<Catalogue>('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODE = 'FEATURE_PROJECT_COSTING';

/** A runner that answers each statement with the first rows whose pattern it matches, recording it. */
function answeringRunner(type: 'postgres' | 'mysql', answers: Array<[RegExp, unknown[] | Error]>) {
	const statements: string[] = [];
	const query = async (sql: string) => {
		statements.push(sql);
		const [, answer] = answers.find(([pattern]) => pattern.test(sql)) ?? [undefined, []];
		if (answer instanceof Error) {
			throw answer;
		}
		return answer;
	};
	return { queryRunner: { connection: { options: { type } }, query } as unknown as QueryRunner, statements };
}

const seed = (queryRunner: QueryRunner) => new SeedProjectCostingFeature1791000094190().up(queryRunner);

describe('SeedProjectCostingFeature1791000094190', () => {
	it('writes the row the core feature catalogue holds for project costing, off by default', () => {
		const { defaultEnabled, ...row } = COMMERCE_CATALOGUE.find((feature) => feature.code === CODE)!;

		expect(row).toEqual(PROJECT_COSTING_FEATURE_ROW);
		expect(defaultEnabled).toBe(false);
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;

		const catalogue = (): Promise<Array<{ id: string; code: string }>> =>
			dataSource.query(
				`SELECT "id", "name", "code", "description", "image", "link", "status", "icon" FROM "feature" ORDER BY "code"`
			);
		const toggles = (): Promise<Array<{ tenantId: string; organizationId: string | null; isEnabled: number }>> =>
			dataSource.query(
				`SELECT "fo"."tenantId", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" ON "feature"."id" = "fo"."featureId" WHERE "feature"."code" = ? ORDER BY "fo"."tenantId", "fo"."organizationId", "fo"."isEnabled"`,
				[CODE]
			);
		const addFeature = () =>
			dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-costing', 'Project costing', '${CODE}', 'Written by the core seed.', 'pages/organization/projects')`
			);

		beforeEach(async () => {
			dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', logging: false });
			await dataSource.initialize();
			await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
			await dataSource.query(
				`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "code" varchar NOT NULL, "description" varchar NOT NULL, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, "isPaid" boolean NOT NULL DEFAULT (0))`
			);
			await dataSource.query(
				`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1))`
			);
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-projects', 'Projects', 'FEATURE_ORGANIZATION_PROJECT', 'The existing projects.', 'organization/projects')`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner?.release();
			await dataSource?.destroy();
		});

		it('adds the row beside the existing catalogue, which it leaves as it is', async () => {
			const [projects] = await catalogue();

			await seed(queryRunner);

			const rows = await catalogue();
			expect(rows).toEqual([
				projects,
				{ ...PROJECT_COSTING_FEATURE_ROW, id: expect.stringMatching(/^[0-9a-f-]{36}$/) }
			]);
		});

		it('gives each live tenant without a live tenant-wide toggle a disabled one, and leaves the others alone', async () => {
			await addFeature();
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now')), ('dune', NULL), ('elm', NULL)`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES ('b1', 'bluebird', NULL, 'f-costing', 1, NULL), ('d1', 'dune', 'org-dune', 'f-costing', 1, NULL), ('e1', 'elm', NULL, 'f-costing', 1, datetime('now')), ('a1', 'acme', NULL, 'f-projects', 1, NULL)`
			);

			await seed(queryRunner);

			expect(await toggles()).toEqual([
				{ tenantId: 'acme', organizationId: null, isEnabled: 0 },
				{ tenantId: 'bluebird', organizationId: null, isEnabled: 1 },
				{ tenantId: 'dune', organizationId: null, isEnabled: 0 },
				{ tenantId: 'dune', organizationId: 'org-dune', isEnabled: 1 },
				{ tenantId: 'elm', organizationId: null, isEnabled: 0 },
				{ tenantId: 'elm', organizationId: null, isEnabled: 1 }
			]);
			expect(
				await dataSource.query(
					`SELECT "id", "isEnabled" FROM "feature_organization" WHERE "featureId" = 'f-projects'`
				)
			).toEqual([{ id: 'a1', isEnabled: 1 }]);
		});

		it('keeps a row the core seed already wrote, and writes nothing when it runs a second time', async () => {
			await addFeature();
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			const rows = await catalogue();
			await seed(queryRunner);
			const written = await toggles();
			const query = jest.spyOn(queryRunner, 'query');

			await seed(queryRunner);

			expect(query.mock.calls.filter(([sql]) => !sql.startsWith('SELECT'))).toEqual([]);
			expect(await catalogue()).toEqual(rows);
			expect(await toggles()).toEqual(written);
			expect(written).toHaveLength(2);
		});

		it('keeps the row and the toggles when it is reverted', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await seed(queryRunner);

			await new SeedProjectCostingFeature1791000094190().down();

			expect(await catalogue()).toHaveLength(2);
			expect(await toggles()).toEqual([{ tenantId: 'acme', organizationId: null, isEnabled: 0 }]);
		});
	});

	it('takes the lock of the set first on PostgreSQL, and spells its parameters for it', async () => {
		const { queryRunner, statements } = answeringRunner('postgres', [[/FROM "tenant"/, [{ id: 'acme' }]]]);

		await seed(queryRunner);

		expect(statements[0]).toContain('pg_advisory_xact_lock');
		expect(statements.filter((sql) => sql.startsWith('INSERT'))).toEqual([
			'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
			'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)'
		]);
	});

	describe('on MySQL', () => {
		const DATABASE: [RegExp, unknown[]] = [/DATABASE\(\)/, [{ database: 'gauzy_acme' }]];
		const ACQUIRED: [RegExp, unknown[]] = [/GET_LOCK/, [{ acquired: 1 }]];

		it('holds a named lock of the database around what it writes', async () => {
			const { queryRunner, statements } = answeringRunner('mysql', [
				DATABASE,
				ACQUIRED,
				[/FROM `tenant`/, [{ id: 'acme' }]]
			]);

			await seed(queryRunner);

			const writes = statements.filter((sql) => sql.startsWith('INSERT'));
			expect(writes).toEqual([
				'INSERT INTO `feature` (`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
			]);
			const locked = statements.findIndex((sql) => sql.includes('GET_LOCK'));
			expect(locked).toBeGreaterThanOrEqual(0);
			expect(locked).toBeLessThan(statements.indexOf(writes[0]));
			expect(statements[statements.length - 1]).toContain('RELEASE_LOCK');
		});

		it('releases the lock when the seed fails, and fails with its error', async () => {
			const { queryRunner, statements } = answeringRunner('mysql', [
				DATABASE,
				ACQUIRED,
				[/^INSERT/, new Error('the disk is full')]
			]);

			await expect(seed(queryRunner)).rejects.toThrow('the disk is full');

			expect(statements[statements.length - 1]).toContain('RELEASE_LOCK');
		});

		it('writes nothing while another process keeps the lock', async () => {
			const { queryRunner, statements } = answeringRunner('mysql', [DATABASE, [/GET_LOCK/, [{ acquired: 0 }]]]);

			await expect(seed(queryRunner)).rejects.toThrow(/lock/i);

			expect(statements.filter((sql) => sql.startsWith('INSERT'))).toEqual([]);
		});
	});
});
