/**
 * The "Platform" category and its reports, filed on a real SQLite database whose catalogue is today's (the core
 * migration that adds the catalogue's feature key run first, as the platform runs it), on a fresh SQLite database with
 * every migration pending, and spelled for PostgreSQL and MySQL through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { REPORT_SLUG_PATTERN } from '@gauzy/core/src/lib/reports/dto/report-authoring.dto';
import { PLATFORM_CATALOGUE_REPORTS, PLATFORM_REPORT_CATEGORY } from '../../report-builder.catalogue';
import { refilePlatformReportCatalogue } from '../platform-report-catalogue';
import { REPORT_BUILDER_MIGRATIONS } from '../report-builder-migrations';
import { reportBuilderMysqlLockName } from '../report-builder-mysql-lock';
import { SeedPlatformReportCatalogue1791000037990 } from './1791000037990-SeedPlatformReportCatalogue';

type FeatureKeyModule =
	typeof import('@gauzy/core/src/lib/database/migrations/1791000037900-AddReportCategoryFeatureKey');

const { AddReportCategoryFeatureKey1791000037900 } = jest.requireActual<FeatureKeyModule>(
	'@gauzy/core/src/lib/database/migrations/1791000037900-AddReportCategoryFeatureKey'
);

const PLATFORM = PLATFORM_REPORT_CATEGORY.id;
const SLUGS = PLATFORM_CATALOGUE_REPORTS.map((report) => report.slug);
const SEEDED_IDS: ReadonlySet<string> = new Set([PLATFORM, ...PLATFORM_CATALOGUE_REPORTS.map((report) => report.id)]);

/** The columns every catalogue table carries, as the platform's SQLite migrations left them. */
const BASE_COLUMNS = `"id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "deletedAt" datetime, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "archivedAt" datetime, "createdByUserId" varchar, "updatedByUserId" varchar, "deletedByUserId" varchar`;

/** Today's report catalogue tables, before the core migration gives them their feature key. */
const CATALOGUE_TABLES = [
	`CREATE TABLE "report_category" (${BASE_COLUMNS}, "name" varchar NOT NULL, "iconClass" varchar)`,
	`CREATE TABLE "report" (${BASE_COLUMNS}, "categoryId" varchar NOT NULL, "name" varchar NOT NULL, "slug" varchar, "description" varchar, "image" varchar, "iconClass" varchar, "showInMenu" boolean NOT NULL DEFAULT (0), CONSTRAINT "FK_report_category" FOREIGN KEY ("categoryId") REFERENCES "report_category" ("id") ON DELETE CASCADE)`,
	`CREATE TABLE "report_organization" (${BASE_COLUMNS}, "tenantId" varchar, "organizationId" varchar, "reportId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1), CONSTRAINT "FK_report_organization_report" FOREIGN KEY ("reportId") REFERENCES "report" ("id") ON DELETE CASCADE)`
];

/** Some of the catalogue every installation holds today. */
const TODAYS_CATALOGUE = [
	`INSERT INTO "report_category" ("id", "name", "iconClass") VALUES ('time-tracking', 'Time Tracking', 'fa-clock'), ('invoicing', 'Invoicing', 'fa-file-invoice-dollar')`,
	`INSERT INTO "report" ("id", "categoryId", "name", "slug", "showInMenu") VALUES ('time-activity', 'time-tracking', 'Time & Activity', 'time-activity', 1), ('weekly', 'time-tracking', 'Weekly', 'weekly', 1), ('project-budgets', 'invoicing', 'Project budgets', 'project-budgets', 0)`,
	`INSERT INTO "report_organization" ("id", "tenantId", "organizationId", "reportId") VALUES ('acme-time-activity', 'acme', 'acme-west', 'time-activity')`
];

/** A SQLite database in a file of its own. */
async function sqliteDatabase(name: string, options: { migrations?: unknown[] } = {}) {
	const dbPath = path.join(os.tmpdir(), `gauzy-${name}-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
	const dataSource = new DataSource({
		type: 'better-sqlite3',
		database: dbPath,
		synchronize: false,
		logging: false,
		migrations: options.migrations as never
	});
	await dataSource.initialize();
	const destroy = async () => {
		if (dataSource.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	};
	return { dataSource, destroy };
}

/** The timestamp TypeORM orders a migration by: the last 13 digits of its name. */
function timestampOf(migration: new () => MigrationInterface): number {
	return Number(String(new migration().name).slice(-13));
}

async function runAll(dataSource: DataSource, statements: readonly string[]): Promise<void> {
	for (const sql of statements) {
		await dataSource.query(sql);
	}
}

/** A PostgreSQL or MySQL runner that records each statement and answers every probe "not there". */
function recordingRunner(type: 'postgres' | 'mysql', options: { acquired?: number } = {}) {
	const statements: Array<{ sql: string; parameters: unknown[] }> = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: true,
		query: async (sql: string, parameters: unknown[] = []) => {
			statements.push({ sql, parameters });
			if (sql.includes('DATABASE()')) {
				return [{ database: 'gauzy_acme' }];
			}
			if (sql.includes('GET_LOCK')) {
				return [{ acquired: options.acquired ?? 1 }];
			}
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

/**
 * A PostgreSQL or MySQL data source whose one runner records, in order, each statement and each transaction step, and
 * fails the first statement that starts with `failingStatement`.
 */
function recordingDataSource(type: 'postgres' | 'mysql', failingStatement?: string) {
	const { queryRunner } = recordingRunner(type);
	const steps: string[] = [];
	let isTransactionActive = false;
	const transactionStep = (step: string, isActiveAfter: boolean) =>
		jest.fn(async () => {
			steps.push(step);
			isTransactionActive = isActiveAfter;
		});
	const runner = {
		connection: queryRunner.connection,
		get isTransactionActive() {
			return isTransactionActive;
		},
		startTransaction: transactionStep('START TRANSACTION', true),
		commitTransaction: transactionStep('COMMIT', false),
		rollbackTransaction: transactionStep('ROLLBACK', false),
		release: jest.fn(async () => {
			steps.push('RELEASE RUNNER');
		}),
		query: async (sql: string, parameters?: unknown[]) => {
			steps.push(sql);
			const fails = failingStatement !== undefined && sql.startsWith(failingStatement);
			if (fails) {
				throw new Error('connection reset');
			}
			return queryRunner.query(sql, parameters);
		}
	};
	const dataSource = { createQueryRunner: () => runner } as unknown as DataSource;
	return { dataSource, steps };
}

describe('SeedPlatformReportCatalogue1791000037990', () => {
	it('runs after the core migration that adds the feature key and after every table and feature migration of the set', () => {
		const timestamps = REPORT_BUILDER_MIGRATIONS.map((migration) => Number(new migration().name.slice(-13)));
		const seed = timestampOf(SeedPlatformReportCatalogue1791000037990);
		const featureKey = timestampOf(AddReportCategoryFeatureKey1791000037900);
		const firstRange = timestamps.filter((timestamp) => timestamp < featureKey);

		expect(seed).toBeGreaterThan(featureKey);
		expect(firstRange).toHaveLength(6);
		expect(seed).toBeGreaterThan(Math.max(...firstRange));
		expect(REPORT_BUILDER_MIGRATIONS).toContain(SeedPlatformReportCatalogue1791000037990);
	});

	it('files eleven reports with distinct ids and slugs a client can route by', () => {
		const ids = new Set(PLATFORM_CATALOGUE_REPORTS.map((report) => report.id));

		expect(PLATFORM_CATALOGUE_REPORTS).toHaveLength(11);
		expect(ids.size).toBe(11);
		expect(ids.has(PLATFORM)).toBe(false);
		expect(new Set(SLUGS).size).toBe(11);
		expect(SLUGS.filter((slug) => !REPORT_SLUG_PATTERN.test(slug))).toEqual([]);
		expect(PLATFORM_REPORT_CATEGORY).toMatchObject({ name: 'Platform', featureKey: 'FEATURE_REPORT_BUILDER' });
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let destroy: () => Promise<void>;
		let queryRunner: QueryRunner;
		const migration = () => new SeedPlatformReportCatalogue1791000037990();

		const categories = async () =>
			dataSource.query(`SELECT "id", "name", "iconClass", "featureKey" FROM "report_category" ORDER BY "id"`);
		const reports = async () =>
			dataSource.query(
				`SELECT "id", "categoryId", "name", "slug", "description", "iconClass", "image", "showInMenu", "featureKey" FROM "report" ORDER BY "id"`
			);
		const catalogue = async () => ({ categories: await categories(), reports: await reports() });

		beforeEach(async () => {
			({ dataSource, destroy } = await sqliteDatabase('platform-report-catalogue'));
			await runAll(dataSource, CATALOGUE_TABLES);
			await runAll(dataSource, TODAYS_CATALOGUE);
			queryRunner = dataSource.createQueryRunner();
			await new AddReportCategoryFeatureKey1791000037900().up(queryRunner);
		});

		afterEach(async () => {
			await queryRunner?.release();
			await destroy();
		});

		it('files the Platform category under the feature code, and its reports under it without a code of their own', async () => {
			const before = await catalogue();

			await migration().up(queryRunner);

			const after = await catalogue();
			expect(after.categories).toEqual(
				expect.arrayContaining([
					{ id: PLATFORM, name: 'Platform', iconClass: 'fa-server', featureKey: 'FEATURE_REPORT_BUILDER' }
				])
			);
			const filed = after.reports.filter((row: { categoryId: string }) => row.categoryId === PLATFORM);
			expect(filed).toEqual(
				expect.arrayContaining(
					PLATFORM_CATALOGUE_REPORTS.map((report) => ({
						...report,
						categoryId: PLATFORM,
						image: null,
						showInMenu: 0,
						featureKey: null
					}))
				)
			);
			expect(filed).toHaveLength(11);
			const isTodays = (row: { id: string }) => !SEEDED_IDS.has(row.id);
			expect(after.categories.filter(isTodays)).toEqual(before.categories);
			expect(after.reports.filter(isTodays)).toEqual(before.reports);
		});

		it('writes nothing when it runs a second time', async () => {
			await migration().up(queryRunner);
			const once = await catalogue();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);

			const writes = query.mock.calls.filter(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(String(sql)));
			expect(writes).toEqual([]);
			expect(await catalogue()).toEqual(once);
		});

		it('leaves a slug a live report holds to that report, and files the others', async () => {
			await dataSource.query(
				`INSERT INTO "report" ("id", "categoryId", "name", "slug") VALUES ('acme-jobs', 'time-tracking', 'Acme jobs', 'job-activity'), ('old-usage', 'time-tracking', 'Old usage', 'report-usage')`
			);
			await dataSource.query(`UPDATE "report" SET "deletedAt" = datetime('now') WHERE "id" = 'old-usage'`);

			await migration().up(queryRunner);

			const bySlug = await dataSource.query(
				`SELECT "id", "slug" FROM "report" WHERE "slug" IN ('job-activity', 'report-usage')`
			);
			const usage = PLATFORM_CATALOGUE_REPORTS.find((report) => report.slug === 'report-usage');
			expect(bySlug).toHaveLength(3);
			expect(bySlug).toEqual(
				expect.arrayContaining([
					{ id: 'acme-jobs', slug: 'job-activity' },
					{ id: 'old-usage', slug: 'report-usage' },
					{ id: usage?.id, slug: 'report-usage' }
				])
			);
			const filed = await dataSource.query(`SELECT "id" FROM "report" WHERE "categoryId" = ?`, [PLATFORM]);
			expect(filed).toHaveLength(10);
		});

		it('removes what it wrote when reverted while nothing refers to it, and files it again the same', async () => {
			const before = await catalogue();
			await migration().up(queryRunner);
			const filed = await catalogue();

			await migration().down(queryRunner);

			expect(await catalogue()).toEqual(before);

			await migration().up(queryRunner);

			expect(await catalogue()).toEqual(filed);
		});

		it('changes nothing when reverted while an organization holds a switch for one of its reports', async () => {
			await migration().up(queryRunner);
			await dataSource.query(
				`INSERT INTO "report_organization" ("id", "tenantId", "organizationId", "reportId", "deletedAt") VALUES ('acme-jobs', 'acme', 'acme-west', ?, datetime('now'))`,
				[PLATFORM_CATALOGUE_REPORTS[4].id]
			);
			const filed = await catalogue();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().down(queryRunner);

			expect(query.mock.calls.filter(([sql]) => String(sql).startsWith('DELETE'))).toEqual([]);
			expect(await catalogue()).toEqual(filed);
		});

		it('changes nothing when reverted while another report is filed under its category', async () => {
			await migration().up(queryRunner);
			await dataSource.query(
				`INSERT INTO "report" ("id", "categoryId", "name", "slug") VALUES ('acme-audit', ?, 'Acme audit', 'acme-audit')`,
				[PLATFORM]
			);
			const filed = await catalogue();

			await migration().down(queryRunner);

			expect(await catalogue()).toEqual(filed);
		});

		it('keeps a report filed by hand under a Platform slug when reverted', async () => {
			await dataSource.query(
				`INSERT INTO "report" ("id", "categoryId", "name", "slug") VALUES ('acme-jobs', 'time-tracking', 'Acme jobs', 'job-activity')`
			);
			await migration().up(queryRunner);

			await migration().down(queryRunner);

			expect(await dataSource.query(`SELECT "id" FROM "report" WHERE "slug" = 'job-activity'`)).toEqual([
				{ id: 'acme-jobs' }
			]);
			expect(await dataSource.query(`SELECT "id" FROM "report_category" WHERE "id" = ?`, [PLATFORM])).toEqual([]);
		});

		describe('after a seed rebuilt the catalogue from the platform’s own list', () => {
			/** What the fresh-install seed leaves: today's catalogue, every row a migration filed gone. */
			const rebuildTodaysCatalogue = async () => {
				await runAll(dataSource, [
					`DELETE FROM "report_organization"`,
					`DELETE FROM "report"`,
					`DELETE FROM "report_category"`,
					...TODAYS_CATALOGUE
				]);
			};

			it('files the rows the migration files, under the feature code', async () => {
				await migration().up(queryRunner);
				const filed = await catalogue();
				await rebuildTodaysCatalogue();
				const rebuilt = await catalogue();

				await refilePlatformReportCatalogue(dataSource);

				expect(rebuilt.categories.map((row: { id: string }) => row.id)).not.toContain(PLATFORM);
				expect(await catalogue()).toEqual(filed);
				expect(
					await dataSource.query(`SELECT "featureKey" FROM "report_category" WHERE "id" = ?`, [PLATFORM])
				).toEqual([{ featureKey: 'FEATURE_REPORT_BUILDER' }]);
			});

			it('writes nothing when it files them a second time', async () => {
				await rebuildTodaysCatalogue();
				await refilePlatformReportCatalogue(dataSource);
				const once = await catalogue();
				const query = jest.spyOn(dataSource.createQueryRunner(), 'query');

				await refilePlatformReportCatalogue(dataSource);

				const writes = query.mock.calls.filter(([sql]) => /^(INSERT|UPDATE|DELETE)/.test(String(sql)));
				expect(query).toHaveBeenCalled();
				expect(writes).toEqual([]);
				expect(await catalogue()).toEqual(once);
			});

			it('writes nothing and keeps the catalogue when a write fails', async () => {
				await rebuildTodaysCatalogue();
				const before = await catalogue();
				const runner = dataSource.createQueryRunner();
				const query = runner.query.bind(runner);
				jest.spyOn(runner, 'query').mockImplementation(async (sql, parameters) => {
					if (sql.startsWith('INSERT INTO "report"')) {
						throw new Error('disk I/O error');
					}
					return query(sql, parameters);
				});

				await expect(refilePlatformReportCatalogue(dataSource)).rejects.toThrow('disk I/O error');

				expect(runner.isTransactionActive).toBe(false);
				expect(await catalogue()).toEqual(before);
			});
		});
	});

	describe('on a fresh SQLite database with every migration pending', () => {
		/** The platform tables the plugin's other migrations read or refer to, as stand-ins with the columns they use. */
		const PLATFORM_TABLES = [
			`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`,
			`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)`,
			`CREATE TABLE "user" ("id" varchar PRIMARY KEY NOT NULL)`,
			`CREATE TABLE "role" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "name" varchar NOT NULL, "deletedAt" datetime)`,
			`CREATE TABLE "role_permission" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "tenantId" varchar, "roleId" varchar NOT NULL, "permission" varchar NOT NULL, "enabled" boolean NOT NULL DEFAULT (0), "createdByUserId" varchar, "updatedByUserId" varchar, "deletedAt" datetime)`,
			`CREATE TABLE "dashboard" ("id" varchar PRIMARY KEY NOT NULL)`,
			`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "code" varchar NOT NULL, "description" varchar NOT NULL, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar)`,
			`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1))`
		];

		it('adds the feature key before the seed writes it, whatever order the packages list their migrations in', async () => {
			// The plugin's set first and the core migration last: the platform merges the lists, then sorts by timestamp.
			const { dataSource, destroy } = await sqliteDatabase('platform-report-catalogue-fresh', {
				migrations: [...REPORT_BUILDER_MIGRATIONS, AddReportCategoryFeatureKey1791000037900]
			});
			try {
				await runAll(dataSource, [...PLATFORM_TABLES, ...CATALOGUE_TABLES]);
				jest.spyOn(console, 'log').mockImplementation(() => undefined);

				const executed = await dataSource.runMigrations({ transaction: 'each' });

				const names = executed.map((entry) => entry.name);
				const seedAt = names.indexOf('SeedPlatformReportCatalogue1791000037990');
				expect(names).toHaveLength(REPORT_BUILDER_MIGRATIONS.length + 1);
				expect(names.indexOf('AddReportCategoryFeatureKey1791000037900')).toBe(seedAt - 1);
				expect(names.slice(0, seedAt - 1)).toEqual([
					'CreateReportDefinitionTables1791000037100',
					'CreateReportRunTables1791000037110',
					'CreateReportSnapshotTables1791000037120',
					'CreateReportScheduleTables1791000037130',
					'CreateReportDashboardTables1791000037140',
					'SeedReportBuilderFeature1791000037150'
				]);
				const platform = await dataSource.query(`SELECT "featureKey" FROM "report_category" WHERE "id" = ?`, [
					PLATFORM
				]);
				expect(platform).toEqual([{ featureKey: 'FEATURE_REPORT_BUILDER' }]);
			} finally {
				jest.restoreAllMocks();
				await destroy();
			}
		});
	});

	describe('on PostgreSQL', () => {
		it("takes the set's lock first, and writes the category, then each report, with PostgreSQL parameters", async () => {
			const { queryRunner, statements } = recordingRunner('postgres');

			await new SeedPlatformReportCatalogue1791000037990().up(queryRunner);

			expect(statements[0]).toEqual({
				sql: 'SELECT pg_advisory_xact_lock(hashtext($1))',
				parameters: ['gauzy-report-builder:migrations']
			});
			const inserts = statements.filter((statement) => statement.sql.startsWith('INSERT'));
			expect(inserts.map((statement) => statement.sql)).toEqual([
				'INSERT INTO "report_category" ("id", "name", "iconClass", "featureKey") VALUES ($1, $2, $3, $4)',
				...SLUGS.map(
					() =>
						'INSERT INTO "report" ("id", "name", "slug", "description", "iconClass", "categoryId") VALUES ($1, $2, $3, $4, $5, $6)'
				)
			]);
			expect(inserts[0].parameters).toEqual([PLATFORM, 'Platform', 'fa-server', 'FEATURE_REPORT_BUILDER']);
			expect(inserts.slice(1).map((statement) => statement.parameters[2])).toEqual(SLUGS);
			expect(statements.some((statement) => statement.sql.includes('GET_LOCK'))).toBe(false);
		});

		it('files them for a seed in a transaction opened before the lock, committed, or rolled back on a failure', async () => {
			const opening = ['START TRANSACTION', 'SELECT pg_advisory_xact_lock(hashtext($1))'];
			const filed = recordingDataSource('postgres');

			await refilePlatformReportCatalogue(filed.dataSource);

			expect(filed.steps.slice(0, 2)).toEqual(opening);
			expect(filed.steps.filter((step) => step.startsWith('INSERT'))).toHaveLength(12);
			expect(filed.steps.slice(-2)).toEqual(['COMMIT', 'RELEASE RUNNER']);
			expect(filed.steps).not.toContain('ROLLBACK');

			const failed = recordingDataSource('postgres', 'INSERT INTO "report" (');

			await expect(refilePlatformReportCatalogue(failed.dataSource)).rejects.toThrow('connection reset');

			expect(failed.steps.slice(0, 2)).toEqual(opening);
			expect(failed.steps.slice(-2)).toEqual(['ROLLBACK', 'RELEASE RUNNER']);
			expect(failed.steps).not.toContain('COMMIT');
		});
	});

	describe('on MySQL', () => {
		it('reads and writes under a named lock scoped to the database, released last', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await new SeedPlatformReportCatalogue1791000037990().up(queryRunner);

			const lockName = reportBuilderMysqlLockName('gauzy_acme');
			const sql = statements.map((statement) => statement.sql);
			const getLock = sql.findIndex((text) => text.includes('GET_LOCK'));
			const releaseLock = sql.findIndex((text) => text.includes('RELEASE_LOCK'));
			expect(sql.slice(0, 2)).toEqual(['SELECT DATABASE() AS `database`', 'SELECT GET_LOCK(?, ?) AS `acquired`']);
			expect(statements[getLock].parameters[0]).toBe(lockName);
			expect(statements[releaseLock].parameters).toEqual([lockName]);
			expect(releaseLock).toBe(sql.length - 1);
			const work = sql.slice(getLock + 1, releaseLock);
			expect(work.filter((text) => text.startsWith('INSERT'))).toEqual([
				'INSERT INTO `report_category` (`id`, `name`, `iconClass`, `featureKey`) VALUES (?, ?, ?, ?)',
				...SLUGS.map(
					() =>
						'INSERT INTO `report` (`id`, `name`, `slug`, `description`, `iconClass`, `categoryId`) VALUES (?, ?, ?, ?, ?, ?)'
				)
			]);
			expect(work.filter((text) => text.startsWith('SELECT `id` FROM'))).toHaveLength(12);
			expect(sql.some((text) => text.includes('pg_advisory'))).toBe(false);
		});

		it('writes nothing when another process keeps the lock', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', { acquired: 0 });

			await expect(new SeedPlatformReportCatalogue1791000037990().up(queryRunner)).rejects.toThrow(
				/Could not acquire the MySQL migration lock/
			);

			expect(statements.some((statement) => /^(INSERT|DELETE)/.test(statement.sql))).toBe(false);
		});

		it('reads the references and deletes under the same lock when reverted', async () => {
			const { queryRunner, statements } = recordingRunner('mysql');

			await new SeedPlatformReportCatalogue1791000037990().down(queryRunner);

			const sql = statements.map((statement) => statement.sql);
			const getLock = sql.findIndex((text) => text.includes('GET_LOCK'));
			const deletes = sql
				.map((text, index) => ({ text, index }))
				.filter((statement) => statement.text.startsWith('DELETE'));
			expect(deletes.map((statement) => statement.text.split(' WHERE')[0])).toEqual([
				'DELETE FROM `report`',
				'DELETE FROM `report_category`'
			]);
			expect(deletes.every((statement) => statement.index > getLock)).toBe(true);
			expect(sql[sql.length - 1]).toBe('SELECT RELEASE_LOCK(?)');
		});

		it('files them for a seed in a transaction opened before the named lock, committed, or rolled back on a failure', async () => {
			const opening = [
				'START TRANSACTION',
				'SELECT DATABASE() AS `database`',
				'SELECT GET_LOCK(?, ?) AS `acquired`'
			];
			const filed = recordingDataSource('mysql');

			await refilePlatformReportCatalogue(filed.dataSource);

			expect(filed.steps.slice(0, 3)).toEqual(opening);
			expect(filed.steps.filter((step) => step.startsWith('INSERT'))).toHaveLength(12);
			expect(filed.steps.slice(-3)).toEqual(['SELECT RELEASE_LOCK(?)', 'COMMIT', 'RELEASE RUNNER']);
			expect(filed.steps).not.toContain('ROLLBACK');

			const failed = recordingDataSource('mysql', 'INSERT INTO `report` (');

			await expect(refilePlatformReportCatalogue(failed.dataSource)).rejects.toThrow('connection reset');

			expect(failed.steps.slice(0, 3)).toEqual(opening);
			expect(failed.steps.slice(-3)).toEqual(['SELECT RELEASE_LOCK(?)', 'ROLLBACK', 'RELEASE RUNNER']);
			expect(failed.steps).not.toContain('COMMIT');
		});
	});
});
