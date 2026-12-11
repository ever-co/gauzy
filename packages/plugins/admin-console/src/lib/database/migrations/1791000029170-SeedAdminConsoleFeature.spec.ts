/**
 * The console's catalogue row, written on a real SQLite database whose catalogue predates the console, and spelled
 * for PostgreSQL through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migration calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { ADMIN_CONSOLE_FEATURE_ROW } from '../../admin-console.features';
import { adminConsoleMysqlLockName } from '../admin-console-migration-lock';
import { SeedAdminConsoleFeature1791000029170 } from './1791000029170-SeedAdminConsoleFeature';

type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { COMMERCE_CATALOGUE } = jest.requireActual<Catalogue>('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODE = 'FEATURE_ADMIN_CONSOLE';

/**
 * A PostgreSQL runner that records each statement, answers each probe of the catalogue row with `found` in turn,
 * and the read of the tenants to disable the console for with `tenantIds`.
 */
function recordingRunner(found: boolean[], tenantIds: string[]) {
	const statements: Array<{ sql: string; parameters: unknown[] }> = [];
	const answers = [...found];
	const queryRunner = {
		connection: { options: { type: 'postgres' } },
		query: jest.fn(async (sql: string, parameters: unknown[] = []) => {
			statements.push({ sql, parameters });
			if (sql.startsWith('SELECT "tenant"')) {
				return tenantIds.map((tenantId) => ({ tenantId }));
			}
			if (sql.startsWith('SELECT "id"')) {
				const isPresent = answers.shift() === true;
				if (isPresent) {
					return [{ id: 'f1' }];
				}
				return [];
			}
			return [];
		})
	};
	return { queryRunner, statements };
}

/** A PostgreSQL runner whose statements answer one after the other as `steps` say. */
function scriptedRunner(steps: Array<() => Promise<unknown>>): QueryRunner {
	const query = jest.fn();
	for (const step of steps) {
		query.mockImplementationOnce(step);
	}
	return { connection: { options: { type: 'postgres' } }, query } as unknown as QueryRunner;
}

const absent = async () => [];
const present = async () => [{ id: 'f1' }];
const refused = (message: string) => async () => {
	throw new Error(message);
};

describe('SeedAdminConsoleFeature1791000029170', () => {
	it('writes the row the core feature catalogue holds for the console, off by default', () => {
		const entry = COMMERCE_CATALOGUE.find((feature) => feature.code === CODE);
		const { defaultEnabled, ...row } = entry;

		expect(row).toEqual(ADMIN_CONSOLE_FEATURE_ROW);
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
		const consoleToggles = async () =>
			dataSource.query(
				`SELECT "fo"."tenantId", "fo"."organizationId", "fo"."isEnabled", "fo"."deletedAt" FROM "feature_organization" "fo" JOIN "feature" ON "feature"."id" = "fo"."featureId" WHERE "feature"."code" = ? ORDER BY "fo"."tenantId", "fo"."id"`,
				[CODE]
			);
		// Typed as the platform calls it, with the query runner it hands every migration.
		const run = (): MigrationInterface => new SeedAdminConsoleFeature1791000029170();

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-admin-feature-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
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
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-search', 'Global search', 'FEATURE_SEARCH', 'The search endpoints.', 'pages/search')`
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

		it('adds the console row beside the existing catalogue', async () => {
			await run().up(queryRunner);

			const rows = await features();
			expect(rows.map((row: { code: string }) => row.code)).toEqual(['FEATURE_ADMIN_CONSOLE', 'FEATURE_SEARCH']);
			const { id, ...written } = rows[0];
			expect(id).toMatch(/^[0-9a-f-]{36}$/);
			expect(written).toEqual(ADMIN_CONSOLE_FEATURE_ROW);
			expect(await consoleToggles()).toEqual([]);
		});

		it('gives each live tenant without a live tenant-wide toggle a disabled one, and leaves every other toggle alone', async () => {
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-console', 'Administration console', 'FEATURE_ADMIN_CONSOLE', 'x', 'y')`
			);
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('globex', NULL), ('initech', datetime('now')), ('umbrella', NULL), ('wayne', NULL)`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES ('g1', 'globex', NULL, 'f-console', 1, NULL), ('u1', 'umbrella', 'org-1', 'f-console', 1, NULL), ('w1', 'wayne', NULL, 'f-console', 1, datetime('now')), ('a1', 'acme', NULL, 'f-search', 1, NULL)`
			);

			await run().up(queryRunner);

			const toggles = await consoleToggles();
			expect(
				toggles.map(({ tenantId, organizationId, isEnabled }) => ({ tenantId, organizationId, isEnabled }))
			).toEqual([
				{ tenantId: 'acme', organizationId: null, isEnabled: 0 },
				{ tenantId: 'globex', organizationId: null, isEnabled: 1 },
				{ tenantId: 'umbrella', organizationId: null, isEnabled: 0 },
				{ tenantId: 'umbrella', organizationId: 'org-1', isEnabled: 1 },
				{ tenantId: 'wayne', organizationId: null, isEnabled: 0 },
				{ tenantId: 'wayne', organizationId: null, isEnabled: 1 }
			]);
			expect(toggles.filter((toggle: { tenantId: string }) => toggle.tenantId === 'initech')).toEqual([]);
		});

		it('is a no-op when it runs a second time: no insert, the same rows', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('globex')`);
			await run().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await consoleToggles();
			const query = jest.spyOn(queryRunner, 'query');

			await run().up(queryRunner);

			const inserts = query.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT'));
			expect(inserts).toEqual([]);
			expect(await features()).toEqual(rowsBefore);
			expect(await consoleToggles()).toEqual(togglesBefore);
			expect(togglesBefore).toHaveLength(2);
		});

		it('leaves a row the fresh-install seed already wrote untouched', async () => {
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-console', 'Administration console', 'FEATURE_ADMIN_CONSOLE', 'Written by the seed.', 'pages/settings/administration')`
			);

			await run().up(queryRunner);

			const consoleRows = (await features()).filter((row: { code: string }) => row.code === CODE);
			expect(consoleRows).toEqual([
				expect.objectContaining({ id: 'f-console', description: 'Written by the seed.' })
			]);
		});

		it('changes nothing on the way down of a fresh installation, where the core seed wrote the row and its toggles', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('globex')`);
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-console', 'Administration console', 'FEATURE_ADMIN_CONSOLE', 'Written by the seed.', 'pages/settings/administration')`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ('seeded', 'acme', 'f-console', 0), ('switched-on', 'globex', 'f-console', 1)`
			);
			await run().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await consoleToggles();
			const query = jest.spyOn(queryRunner, 'query');

			await run().down(queryRunner);

			expect(query).not.toHaveBeenCalled();
			expect(await features()).toEqual(rowsBefore);
			expect(await consoleToggles()).toEqual(togglesBefore);
			expect(togglesBefore).toHaveLength(2);
		});

		it('changes nothing on the way down of an upgraded installation either', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await run().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await consoleToggles();

			await run().down(queryRunner);

			expect(await features()).toEqual(rowsBefore);
			expect(await consoleToggles()).toEqual(togglesBefore);
			expect(rowsBefore.map((row: { code: string }) => row.code)).toContain(CODE);
		});
	});

	describe('on PostgreSQL', () => {
		it('takes the console lock, inserts with numbered parameters and disables the console for each tenant', async () => {
			const { queryRunner, statements } = recordingRunner([false, true], ['acme']);

			await new SeedAdminConsoleFeature1791000029170().up(queryRunner as unknown as QueryRunner);

			expect(statements[0].sql).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			expect(statements[0].parameters).toEqual(['gauzy-admin-console:migrations']);
			const inserts = statements.filter((statement) => statement.sql.startsWith('INSERT'));
			expect(inserts[0].sql).toBe(
				'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
			);
			expect(inserts[0].parameters.slice(1)).toEqual([
				'Administration console',
				CODE,
				ADMIN_CONSOLE_FEATURE_ROW.description,
				null,
				'pages/settings/administration',
				'info',
				'settings-2-outline'
			]);
			expect(inserts[1].sql).toBe(
				'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)'
			);
			expect(inserts[1].parameters.slice(1)).toEqual(['acme', 'f1']);
			const tenants = statements.find((statement) => statement.sql.startsWith('SELECT "tenant"'));
			expect(tenants.sql).toContain('"tenant"."deletedAt" IS NULL');
			expect(tenants.sql).toContain('"fo"."organizationId" IS NULL AND "fo"."deletedAt" IS NULL');
		});

		it('takes a row another process wrote meanwhile as written, and raises any other failure', async () => {
			// In order: the lock, the probe, the insert, the second probe, then the tenants to disable it for.
			const racing = scriptedRunner([absent, absent, refused('duplicate key value'), present, absent]);
			const failing = scriptedRunner([absent, absent, refused('disk full'), absent]);

			await expect(new SeedAdminConsoleFeature1791000029170().up(racing)).resolves.toBeUndefined();
			await expect(new SeedAdminConsoleFeature1791000029170().up(failing)).rejects.toThrow('disk full');
		});
	});

	describe('on MySQL', () => {
		const LOCK = adminConsoleMysqlLockName('gauzy_acme');
		const DATABASE_READ = { sql: 'SELECT DATABASE() AS `database`', parameters: [] };

		/**
		 * A MySQL runner that records each statement: the named lock answers `acquired`, the probes of the catalogue
		 * row answer `found` in turn, the read of the tenants answers `tenantIds`, and the catalogue insert fails with
		 * `insertError` when one is given.
		 */
		function mysqlRunner(options: {
			acquired: number;
			found: boolean[];
			tenantIds: string[];
			insertError?: string;
		}) {
			const statements: Array<{ sql: string; parameters: unknown[] }> = [];
			const answers = [...options.found];
			const query = async (sql: string, parameters: unknown[] = []) => {
				statements.push({ sql, parameters });
				if (sql === DATABASE_READ.sql) {
					return [{ database: 'gauzy_acme' }];
				}
				if (sql.startsWith('SELECT GET_LOCK')) {
					return [{ acquired: options.acquired }];
				}
				if (sql.startsWith('SELECT `tenant`')) {
					return options.tenantIds.map((tenantId) => ({ tenantId }));
				}
				if (sql.startsWith('SELECT `id`')) {
					const isPresent = answers.shift() === true;
					if (isPresent) {
						return [{ id: 'f1' }];
					}
					return [];
				}
				const failsInsert = Boolean(options.insertError) && sql.startsWith('INSERT INTO `feature`');
				if (failsInsert) {
					throw new Error(options.insertError);
				}
				return [];
			};
			const queryRunner = { connection: { options: { type: 'mysql' } }, query } as unknown as QueryRunner;
			return { queryRunner, statements };
		}

		it('takes the named lock first and releases it last, around the row and the toggles', async () => {
			const { queryRunner, statements } = mysqlRunner({ acquired: 1, found: [false, true], tenantIds: ['acme'] });

			await new SeedAdminConsoleFeature1791000029170().up(queryRunner);

			expect(statements[0]).toEqual(DATABASE_READ);
			expect(statements[1]).toEqual({ sql: 'SELECT GET_LOCK(?, 120) AS `acquired`', parameters: [LOCK] });
			expect(statements[statements.length - 1]).toEqual({ sql: 'SELECT RELEASE_LOCK(?)', parameters: [LOCK] });
			const inserts = statements.filter((statement) => statement.sql.startsWith('INSERT'));
			expect(inserts.map((statement) => statement.sql)).toEqual([
				'INSERT INTO `feature` (`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
			]);
			expect(statements.filter((statement) => statement.sql.includes('LOCK'))).toHaveLength(2);
		});

		it('releases the named lock when the seed fails', async () => {
			const { queryRunner, statements } = mysqlRunner({
				acquired: 1,
				found: [false, false],
				tenantIds: [],
				insertError: 'disk full'
			});

			await expect(new SeedAdminConsoleFeature1791000029170().up(queryRunner)).rejects.toThrow('disk full');

			expect(statements[1].sql).toBe('SELECT GET_LOCK(?, 120) AS `acquired`');
			expect(statements[statements.length - 1]).toEqual({ sql: 'SELECT RELEASE_LOCK(?)', parameters: [LOCK] });
		});

		it('writes nothing when the named lock cannot be taken', async () => {
			const { queryRunner, statements } = mysqlRunner({ acquired: 0, found: [false], tenantIds: ['acme'] });

			await expect(new SeedAdminConsoleFeature1791000029170().up(queryRunner)).rejects.toThrow(
				`Could not acquire the MySQL migration lock ${LOCK}.`
			);

			expect(statements.map((statement) => statement.sql)).toEqual([
				DATABASE_READ.sql,
				'SELECT GET_LOCK(?, 120) AS `acquired`'
			]);
		});
	});
});
