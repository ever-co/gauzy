/**
 * The report builder's catalogue row and its disabled toggles, written on a real SQLite database whose catalogue
 * predates the report builder, and spelled for PostgreSQL and MySQL through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { REPORT_BUILDER_FEATURE_ROW } from '../../report-builder.features';
import { reportBuilderMysqlLockName } from '../report-builder-mysql-lock';
import { SeedReportBuilderFeature1791000037150 } from './1791000037150-SeedReportBuilderFeature';

type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { COMMERCE_CATALOGUE } = jest.requireActual<Catalogue>('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODE = 'FEATURE_REPORT_BUILDER';

interface IToggleRow {
	tenantId: string;
	organizationId: string | null;
	isEnabled: number;
}

/** A runner whose statements answer one after the other as `steps` say, recording each statement. */
function scriptedRunner(steps: Array<() => Promise<unknown>>, type: 'postgres' | 'mysql' = 'postgres') {
	const statements: string[] = [];
	const query = jest.fn(async (sql: string) => {
		statements.push(sql);
		const step = steps.shift();
		if (step) {
			return step();
		}
		return [];
	});
	const queryRunner = { connection: { options: { type } }, query } as unknown as QueryRunner;
	return { queryRunner, statements };
}

const nothing = async () => [];
const absent = async () => [];
const present = async () => [{ id: 'f-report-builder' }];
const refused = async () => {
	throw new Error('duplicate key value violates unique constraint');
};
const database = async () => [{ database: 'gauzy_acme' }];
const acquired = async () => [{ acquired: 1 }];
const notAcquired = async () => [{ acquired: 0 }];

const MYSQL_DATABASE = 'SELECT DATABASE() AS `database`';
const MYSQL_LOCK = 'SELECT GET_LOCK(?, 120) AS `acquired`';
const MYSQL_RELEASE = 'SELECT RELEASE_LOCK(?)';

describe('SeedReportBuilderFeature1791000037150', () => {
	it('writes the row the core feature catalogue holds for the report builder, off by default', () => {
		const entry = COMMERCE_CATALOGUE.find((feature) => feature.code === CODE);
		expect(entry).toBeDefined();
		const { defaultEnabled, ...row } = entry ?? { defaultEnabled: true };

		expect(row).toEqual(REPORT_BUILDER_FEATURE_ROW);
		expect(defaultEnabled).toBe(false);
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;

		const features = async () =>
			dataSource.query(
				`SELECT "id", "name", "code", "description", "image", "link", "status", "icon" FROM "feature" ORDER BY "code"`
			);
		const reportBuilderToggles = async (): Promise<IToggleRow[]> =>
			dataSource.query(
				`SELECT "fo"."tenantId", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" ON "feature"."id" = "fo"."featureId" WHERE "feature"."code" = ? ORDER BY "fo"."tenantId", "fo"."organizationId", "fo"."isEnabled"`,
				[CODE]
			);
		const migration = () => new SeedReportBuilderFeature1791000037150();

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-report-builder-feature-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
			);
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: dbPath,
				synchronize: false,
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
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-report', 'Reports', 'FEATURE_REPORT', 'The existing reports.', 'reports')`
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

		it('adds the report builder row beside the existing catalogue, which it leaves as it is', async () => {
			const before = await features();

			await migration().up(queryRunner);

			const rows = await features();
			expect(rows.map((row: { code: string }) => row.code)).toEqual(['FEATURE_REPORT', CODE]);
			const { id, ...written } = rows[1];
			expect(id).toMatch(/^[0-9a-f-]{36}$/);
			expect(written).toEqual(REPORT_BUILDER_FEATURE_ROW);
			expect(rows[0]).toEqual(before[0]);
		});

		it('gives each live tenant without a live tenant-wide toggle a disabled one, and leaves every other toggle alone', async () => {
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-builder', 'Report builder', '${CODE}', 'x', 'y')`
			);
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now')), ('dune', NULL), ('elm', NULL)`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES ('b1', 'bluebird', NULL, 'f-builder', 1, NULL), ('d1', 'dune', 'org-dune', 'f-builder', 1, NULL), ('e1', 'elm', NULL, 'f-builder', 1, datetime('now')), ('a1', 'acme', NULL, 'f-report', 1, NULL)`
			);

			await migration().up(queryRunner);

			expect(await reportBuilderToggles()).toEqual([
				{ tenantId: 'acme', organizationId: null, isEnabled: 0 },
				{ tenantId: 'bluebird', organizationId: null, isEnabled: 1 },
				{ tenantId: 'dune', organizationId: null, isEnabled: 0 },
				{ tenantId: 'dune', organizationId: 'org-dune', isEnabled: 1 },
				{ tenantId: 'elm', organizationId: null, isEnabled: 0 },
				{ tenantId: 'elm', organizationId: null, isEnabled: 1 }
			]);
			const reportToggles = await dataSource.query(
				`SELECT "id", "isEnabled" FROM "feature_organization" WHERE "featureId" = 'f-report'`
			);
			expect(reportToggles).toEqual([{ id: 'a1', isEnabled: 1 }]);
		});

		it('writes nothing when it runs a second time', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await migration().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await reportBuilderToggles();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);

			const writes = query.mock.calls.filter(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(String(sql)));
			expect(writes).toEqual([]);
			expect(await features()).toEqual(rowsBefore);
			expect(await reportBuilderToggles()).toEqual(togglesBefore);
			expect(togglesBefore).toHaveLength(2);
		});

		it('leaves a row the fresh-install seed already wrote untouched', async () => {
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-builder', 'Report builder', '${CODE}', 'Written by the seed.', 'pages/reports/library')`
			);

			await migration().up(queryRunner);

			const builderRows = (await features()).filter((row: { code: string }) => row.code === CODE);
			expect(builderRows).toEqual([
				expect.objectContaining({ id: 'f-builder', description: 'Written by the seed.' })
			]);
		});

		it('keeps the row the core seed wrote, and the toggles administrators set, when it is reverted on a fresh installation', async () => {
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-builder', 'Report builder', '${CODE}', 'Written by the seed.', 'pages/reports/library')`
			);
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ('a1', 'acme', 'f-builder', 1), ('b1', 'bluebird', 'f-builder', 0)`
			);
			await migration().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await dataSource.query(
				`SELECT "id", "isEnabled" FROM "feature_organization" ORDER BY "id"`
			);
			const query = jest.spyOn(queryRunner, 'query');

			await migration().down();

			expect(query).not.toHaveBeenCalled();
			expect(await features()).toEqual(rowsBefore);
			expect(
				await dataSource.query(`SELECT "id", "isEnabled" FROM "feature_organization" ORDER BY "id"`)
			).toEqual(togglesBefore);
			expect(togglesBefore).toEqual([
				{ id: 'a1', isEnabled: 1 },
				{ id: 'b1', isEnabled: 0 }
			]);
		});

		it('keeps the row and the toggles it wrote itself when it is reverted on an existing installation', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await migration().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await reportBuilderToggles();

			await migration().down();

			expect(await features()).toEqual(rowsBefore);
			expect(await reportBuilderToggles()).toEqual(togglesBefore);
			expect(togglesBefore).toEqual([{ tenantId: 'acme', organizationId: null, isEnabled: 0 }]);
		});
	});

	describe('on PostgreSQL', () => {
		it("takes the set's lock first and spells its parameters for PostgreSQL", async () => {
			const { queryRunner, statements } = scriptedRunner([
				nothing,
				absent,
				nothing,
				present,
				async () => [{ tenantId: 'acme' }]
			]);

			await new SeedReportBuilderFeature1791000037150().up(queryRunner);

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			expect(statements[2]).toMatch(
				/^INSERT INTO "feature" \("id", "name", "code", "description", "image", "link", "status", "icon"\) VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8\)$/
			);
			expect(statements[5]).toBe(
				'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)'
			);
		});

		it('takes the row another process wrote between its probe and its insert', async () => {
			const { queryRunner, statements } = scriptedRunner([nothing, absent, refused, present, nothing]);

			await new SeedReportBuilderFeature1791000037150().up(queryRunner);

			expect(statements).toHaveLength(5);
		});

		it('fails with the insert error when the row is still absent after it', async () => {
			const { queryRunner } = scriptedRunner([nothing, absent, refused, absent]);

			await expect(new SeedReportBuilderFeature1791000037150().up(queryRunner)).rejects.toThrow(
				'duplicate key value violates unique constraint'
			);
		});
	});

	describe('on MySQL', () => {
		it('holds a named lock first, writes with MySQL parameters inside it, and releases it last', async () => {
			const { queryRunner, statements } = scriptedRunner(
				[database, acquired, absent, nothing, present, async () => [{ tenantId: 'acme' }], nothing, nothing],
				'mysql'
			);

			await new SeedReportBuilderFeature1791000037150().up(queryRunner);

			expect(statements[0]).toBe(MYSQL_DATABASE);
			expect(statements[1]).toBe(MYSQL_LOCK);
			expect(statements[3]).toMatch(
				/^INSERT INTO `feature` \(`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`\) VALUES \(\?, \?, \?, \?, \?, \?, \?, \?\)$/
			);
			expect(statements[6]).toBe(
				'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
			);
			expect(statements[statements.length - 1]).toBe(MYSQL_RELEASE);
			expect(statements.filter((sql) => sql === MYSQL_LOCK)).toHaveLength(1);
			expect(statements.filter((sql) => sql === MYSQL_RELEASE)).toHaveLength(1);
			expect(statements.some((sql) => sql.includes('pg_advisory'))).toBe(false);
		});

		it('releases the lock when the seed fails, and fails with the error of the seed', async () => {
			const { queryRunner, statements } = scriptedRunner(
				[database, acquired, absent, refused, absent, nothing],
				'mysql'
			);

			await expect(new SeedReportBuilderFeature1791000037150().up(queryRunner)).rejects.toThrow(
				'duplicate key value violates unique constraint'
			);

			expect(statements[1]).toBe(MYSQL_LOCK);
			expect(statements[statements.length - 1]).toBe(MYSQL_RELEASE);
		});

		it('writes nothing when another process keeps the lock', async () => {
			const { queryRunner, statements } = scriptedRunner([database, notAcquired], 'mysql');

			await expect(new SeedReportBuilderFeature1791000037150().up(queryRunner)).rejects.toThrow(
				`Could not acquire the MySQL migration lock ${reportBuilderMysqlLockName('gauzy_acme')}.`
			);

			expect(statements).toEqual([MYSQL_DATABASE, MYSQL_LOCK]);
		});
	});
});
