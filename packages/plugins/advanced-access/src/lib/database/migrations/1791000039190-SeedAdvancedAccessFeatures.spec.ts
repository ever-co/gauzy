/**
 * The four catalogue rows and the disabled toggles, written on a real SQLite database whose catalogue predates the
 * plugin, and spelled for PostgreSQL and MySQL through runners that record each statement.
 */
// The core barrel boots the whole application graph; the migration calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { ADVANCED_ACCESS_FEATURE_ROWS } from '../../advanced-access.features';
import { advancedAccessMysqlLockName } from '../advanced-access-migration-start';
import { SeedAdvancedAccessFeatures1791000039190 } from './1791000039190-SeedAdvancedAccessFeatures';

type Catalogue = typeof import('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const { COMMERCE_CATALOGUE } = jest.requireActual<Catalogue>('@gauzy/core/src/lib/feature/commerce-feature-catalogue');

const CODES = [
	'FEATURE_ADVANCED_ACCESS',
	'FEATURE_ACCESS_RECORD_RULES',
	'FEATURE_ACCESS_DIRECTORY',
	'FEATURE_ACCESS_PRIVACY'
];
const SET_LOCK = 'gauzy-advanced-access:migrations';
const DATABASE = 'gauzy_acme';
const DATABASE_LOCK = advancedAccessMysqlLockName(DATABASE);

interface IRecorded {
	sql: string;
	parameters: unknown[];
}

interface IRunnerScript {
	/** The codes whose catalogue row the probes find. */
	present: string[];
	/** The pairs the query of missing toggles answers. */
	missing: Array<{ tenantId: string; featureId: string }>;
	/** The error a catalogue insert fails with, if any. */
	insertError?: string;
	/** What `GET_LOCK` answers on MySQL. */
	acquired?: number;
}

function startsWithEither(sql: string, postgres: string, mysql: string): boolean {
	const isPostgres = sql.startsWith(postgres);
	const isMysql = sql.startsWith(mysql);
	return isPostgres || isMysql;
}

function isFeatureProbe(sql: string): boolean {
	return startsWithEither(sql, 'SELECT "id" FROM "feature"', 'SELECT `id` FROM `feature`');
}

function isMissingTogglesQuery(sql: string): boolean {
	return startsWithEither(sql, 'SELECT "t"."id" AS "tenantId"', 'SELECT `t`.`id` AS `tenantId`');
}

function isCatalogueInsert(sql: string): boolean {
	return startsWithEither(sql, 'INSERT INTO "feature" ', 'INSERT INTO `feature` ');
}

/** What a recording runner answers to one statement, as the script says. */
function answerOf(sql: string, parameters: unknown[], script: IRunnerScript): unknown[] {
	if (sql.startsWith('SELECT DATABASE()')) {
		return [{ database: DATABASE }];
	}
	if (sql.startsWith('SELECT GET_LOCK')) {
		return [{ acquired: script.acquired ?? 1 }];
	}
	if (isFeatureProbe(sql)) {
		const isPresent = script.present.includes(String(parameters[0]));
		if (isPresent) {
			return [{ id: `feature-${parameters[0]}` }];
		}
		return [];
	}
	if (isMissingTogglesQuery(sql)) {
		return script.missing;
	}
	const failsInsert = isCatalogueInsert(sql) && Boolean(script.insertError);
	if (failsInsert) {
		throw new Error(script.insertError);
	}
	return [];
}

/** A runner of a dialect without a server here: it records each statement and answers as the script says. */
function recordingRunner(type: 'postgres' | 'mysql', script: IRunnerScript) {
	const statements: IRecorded[] = [];
	const query = async (sql: string, parameters: unknown[] = []) => {
		statements.push({ sql, parameters });
		return answerOf(sql, parameters, script);
	};
	const queryRunner = { connection: { options: { type } }, query } as unknown as QueryRunner;
	return { queryRunner, statements };
}

function inserts(statements: IRecorded[]): IRecorded[] {
	return statements.filter((statement) => statement.sql.startsWith('INSERT'));
}

const migration = () => new SeedAdvancedAccessFeatures1791000039190();

describe('SeedAdvancedAccessFeatures1791000039190', () => {
	it('writes the rows the core feature catalogue holds for the four codes, each off by default', () => {
		for (const row of ADVANCED_ACCESS_FEATURE_ROWS) {
			const entry = COMMERCE_CATALOGUE.find((feature) => feature.code === row.code);
			const { defaultEnabled, ...catalogueRow } = entry;

			expect(catalogueRow).toEqual(row);
			expect(defaultEnabled).toBe(false);
		}
		expect(ADVANCED_ACCESS_FEATURE_ROWS.map((row) => row.code)).toEqual(CODES);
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
				`SELECT "fo"."tenantId", "f"."code", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" "f" ON "f"."id" = "fo"."featureId" WHERE "f"."code" LIKE 'FEATURE_A%' ORDER BY "fo"."tenantId", "f"."code", "fo"."isEnabled", "fo"."organizationId"`
			);
		const addMainRow = (description: string) =>
			dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-access', 'Advanced access control', 'FEATURE_ADVANCED_ACCESS', ?, 'pages/settings/security')`,
				[description]
			);

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'advanced-access-feature-seed-'));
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
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-roles', 'Roles', 'FEATURE_ROLES_PERMISSION', 'Roles and permissions.', 'settings/roles')`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
		});

		it('adds the four rows beside the existing catalogue, and no toggle on an installation without tenants', async () => {
			await migration().up(queryRunner);

			const rows = await features();
			const written = rows.filter((row: { code: string }) => CODES.includes(row.code));
			expect(rows.map((row: { code: string }) => row.code)).toEqual(
				[...CODES, 'FEATURE_ROLES_PERMISSION'].sort()
			);
			for (const { id, ...row } of written) {
				expect(id).toMatch(/^[0-9a-f-]{36}$/);
				expect(ADVANCED_ACCESS_FEATURE_ROWS).toContainEqual(row);
			}
			expect(await toggles()).toEqual([]);
		});

		it('disables each code for each live tenant without a live tenant-wide toggle, and keeps every other toggle', async () => {
			await addMainRow('Written by the seed.');
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now'))`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES ('b1', 'bluebird', NULL, 'f-access', 1, NULL), ('b2', 'bluebird', 'org-1', 'f-access', 1, NULL), ('a1', 'acme', NULL, 'f-access', 1, datetime('now')), ('r1', 'acme', NULL, 'f-roles', 1, NULL)`
			);

			await migration().up(queryRunner);

			const off = (tenantId: string, code: string) => ({ tenantId, code, organizationId: null, isEnabled: 0 });
			expect(await toggles()).toEqual([
				off('acme', 'FEATURE_ACCESS_DIRECTORY'),
				off('acme', 'FEATURE_ACCESS_PRIVACY'),
				off('acme', 'FEATURE_ACCESS_RECORD_RULES'),
				off('acme', 'FEATURE_ADVANCED_ACCESS'),
				{ tenantId: 'acme', code: 'FEATURE_ADVANCED_ACCESS', organizationId: null, isEnabled: 1 },
				off('bluebird', 'FEATURE_ACCESS_DIRECTORY'),
				off('bluebird', 'FEATURE_ACCESS_PRIVACY'),
				off('bluebird', 'FEATURE_ACCESS_RECORD_RULES'),
				{ tenantId: 'bluebird', code: 'FEATURE_ADVANCED_ACCESS', organizationId: null, isEnabled: 1 },
				{ tenantId: 'bluebird', code: 'FEATURE_ADVANCED_ACCESS', organizationId: 'org-1', isEnabled: 1 }
			]);
			const rolesToggles = await dataSource.query(
				`SELECT "id", "isEnabled" FROM "feature_organization" WHERE "featureId" = 'f-roles'`
			);
			expect(rolesToggles).toEqual([{ id: 'r1', isEnabled: 1 }]);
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
			expect(togglesBefore).toHaveLength(8);
		});

		it('leaves a row the fresh-install seed wrote as it is', async () => {
			await addMainRow('Written by the seed.');

			await migration().up(queryRunner);

			const mainRows = (await features()).filter((row: { code: string }) => row.code === CODES[0]);
			expect(mainRows).toEqual([
				expect.objectContaining({ id: 'f-access', description: 'Written by the seed.' })
			]);
		});

		it('changes nothing on the way down, where the core seed wrote the rows and administrators set the toggles', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await addMainRow('Written by the seed.');
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ('switched-on', 'bluebird', 'f-access', 1)`
			);
			await migration().up(queryRunner);
			const rowsBefore = await features();
			const togglesBefore = await toggles();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().down();

			expect(query).not.toHaveBeenCalled();
			expect(await features()).toEqual(rowsBefore);
			expect(await toggles()).toEqual(togglesBefore);
			expect(togglesBefore).toHaveLength(8);
		});
	});

	describe('on PostgreSQL', () => {
		it('takes the set lock first, then writes the missing rows and disabled toggles with numbered parameters', async () => {
			const { queryRunner, statements } = recordingRunner('postgres', {
				present: CODES.slice(1),
				missing: [{ tenantId: 'acme', featureId: 'feature-1' }]
			});

			await migration().up(queryRunner);

			expect(statements[0]).toEqual({
				sql: 'SELECT pg_advisory_xact_lock(hashtext($1))',
				parameters: [SET_LOCK]
			});
			expect(statements.some((statement) => statement.sql.includes('DATABASE()'))).toBe(false);
			const [row, toggle] = inserts(statements);
			expect(row.sql).toBe(
				'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
			);
			expect(row.parameters.slice(1)).toEqual([
				'Advanced access control',
				'FEATURE_ADVANCED_ACCESS',
				ADVANCED_ACCESS_FEATURE_ROWS[0].description,
				null,
				'pages/settings/security',
				'info',
				'shield-outline'
			]);
			expect(toggle.sql).toBe(
				'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)'
			);
			expect(toggle.parameters.slice(1)).toEqual(['acme', 'feature-1']);
			const missing = statements.find((statement) => isMissingTogglesQuery(statement.sql));
			expect(missing.sql).toContain('"f"."code" IN ($1, $2, $3, $4)');
			expect(missing.sql).toContain('"t"."deletedAt" IS NULL');
			expect(missing.sql).toContain('"fo"."organizationId" IS NULL AND "fo"."deletedAt" IS NULL');
			expect(missing.parameters).toEqual(CODES);
		});

		it('raises a failed insert', async () => {
			const { queryRunner } = recordingRunner('postgres', { present: [], missing: [], insertError: 'disk full' });

			await expect(migration().up(queryRunner)).rejects.toThrow('disk full');
		});
	});

	describe('on MySQL', () => {
		it('holds a named lock scoped to the database around the rows and the toggles, released last', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', {
				present: [],
				missing: [{ tenantId: 'acme', featureId: 'feature-1' }]
			});

			await migration().up(queryRunner);

			expect(statements[0]).toEqual({ sql: 'SELECT DATABASE() AS `database`', parameters: [] });
			expect(statements[1]).toEqual({
				sql: 'SELECT GET_LOCK(?, ?) AS `acquired`',
				parameters: [DATABASE_LOCK, 120]
			});
			expect(statements[statements.length - 1]).toEqual({
				sql: 'SELECT RELEASE_LOCK(?)',
				parameters: [DATABASE_LOCK]
			});
			expect(inserts(statements).map((statement) => statement.sql)).toEqual([
				...CODES.map(
					() =>
						'INSERT INTO `feature` (`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
				),
				'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
			]);
			expect(statements.filter((statement) => statement.sql.includes('_LOCK('))).toHaveLength(2);
		});

		it('names the lock after the set and a digest of the database, under 64 characters', () => {
			const other = advancedAccessMysqlLockName('gauzy_globex');

			expect(DATABASE_LOCK.startsWith(`${SET_LOCK}:`)).toBe(true);
			expect(DATABASE_LOCK.length).toBeLessThan(64);
			expect(other).not.toBe(DATABASE_LOCK);
			expect(advancedAccessMysqlLockName(DATABASE)).toBe(DATABASE_LOCK);
		});

		it('releases the named lock when the seed fails', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', {
				present: [],
				missing: [],
				insertError: 'disk full'
			});

			await expect(migration().up(queryRunner)).rejects.toThrow('disk full');

			expect(statements[1].sql).toBe('SELECT GET_LOCK(?, ?) AS `acquired`');
			expect(statements[statements.length - 1]).toEqual({
				sql: 'SELECT RELEASE_LOCK(?)',
				parameters: [DATABASE_LOCK]
			});
		});

		it('writes nothing when the named lock cannot be taken', async () => {
			const { queryRunner, statements } = recordingRunner('mysql', {
				acquired: 0,
				present: [],
				missing: [{ tenantId: 'acme', featureId: 'feature-1' }]
			});

			await expect(migration().up(queryRunner)).rejects.toThrow(
				`Could not acquire the MySQL migration lock ${DATABASE_LOCK}.`
			);

			expect(statements.map((statement) => statement.sql)).toEqual([
				'SELECT DATABASE() AS `database`',
				'SELECT GET_LOCK(?, ?) AS `acquired`'
			]);
		});
	});
});
