import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { databaseScopedMysqlLockName, MigrationFeatureRow, seedDefaultOffFeatures } from './migration-helpers';
import {
	advisoryLockStatement,
	isWrite,
	mysqlLockOf,
	RECORDED_MYSQL_DATABASE,
	recordingRunner
} from './testing/role-grant-step';

const ACME_LOCK = 'gauzy-acme:migrations';

const FEATURES: MigrationFeatureRow[] = [
	{
		name: 'Acme records',
		code: 'FEATURE_ACME_RECORDS',
		description: 'Records of Acme.',
		image: null,
		link: 'pages/acme',
		status: 'info',
		icon: 'file-outline'
	},
	{
		name: 'Acme forms',
		code: 'FEATURE_ACME_FORMS',
		description: 'Forms of Acme.',
		image: null,
		link: 'pages/acme/forms',
		status: 'info',
		icon: 'edit-outline'
	}
];
const CODES = FEATURES.map(({ code }) => code);

interface IToggleRow {
	tenantId: string;
	code: string;
	organizationId: string | null;
	isEnabled: number;
}

/** The toggle the step writes for a tenant that has none. */
function switchedOff(tenantId: string, code: string): IToggleRow {
	return { tenantId, code, organizationId: null, isEnabled: 0 };
}

/** The recording runner of a dialect, answering that tenant `acme` has no toggle for the first feature. */
function runnerWithUndecidedTenant(type: 'postgres' | 'mysql', options: { acquired?: number } = {}) {
	const recorded = recordingRunner(type, options);
	const answer = recorded.queryRunner.query.bind(recorded.queryRunner);
	recorded.queryRunner.query = async (sql: string, parameters?: unknown[]) => {
		const rows = await answer(sql, parameters);
		return sql.includes('CROSS JOIN') ? [{ tenantId: 'acme', featureId: 'feature-1' }] : rows;
	};
	return recorded;
}

describe('seedDefaultOffFeatures', () => {
	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;
		let queryRunner: QueryRunner;

		const seed = (features = FEATURES) => seedDefaultOffFeatures(queryRunner, ACME_LOCK, features);
		const catalogue = () =>
			dataSource.query(
				`SELECT "name", "code", "description", "image", "link", "status", "icon" FROM "feature" ORDER BY "code" DESC`
			);
		const toggles = (): Promise<IToggleRow[]> =>
			dataSource.query(
				`SELECT "fo"."tenantId", "f"."code", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" "f" ON "f"."id" = "fo"."featureId" WHERE "fo"."deletedAt" IS NULL ORDER BY "fo"."tenantId", "f"."code", "fo"."organizationId"`
			);

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'gauzy-default-off-features-'));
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

		it('writes each missing row as the plugin ships it, and no toggle without tenants', async () => {
			await seed();

			expect(await catalogue()).toEqual(FEATURES);
			expect(await toggles()).toEqual([]);
		});

		it('leaves a row that exists as it is', async () => {
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-1', 'Renamed', 'FEATURE_ACME_RECORDS', 'Changed.', 'pages/other')`
			);

			await seed();

			const [records, forms] = await catalogue();
			expect(records).toEqual(expect.objectContaining({ name: 'Renamed', link: 'pages/other' }));
			expect(forms).toEqual(FEATURES[1]);
		});

		it('switches the features off for each live tenant that has not decided, and keeps every decision', async () => {
			await dataSource.query(
				`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('acme', NULL), ('bluebird', NULL), ('cedar', datetime('now'))`
			);
			await dataSource.query(
				`INSERT INTO "feature" ("id", "name", "code", "description", "link") VALUES ('f-1', 'Acme records', 'FEATURE_ACME_RECORDS', 'x', 'x'), ('f-other', 'Other', 'FEATURE_OTHER', 'x', 'x')`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "organizationId", "featureId", "isEnabled", "deletedAt") VALUES ('b1', 'bluebird', NULL, 'f-1', 1, NULL), ('a1', 'acme', NULL, 'f-1', 1, datetime('now')), ('a2', 'acme', 'org-1', 'f-1', 1, NULL)`
			);

			await seed();

			expect(await toggles()).toEqual([
				switchedOff('acme', 'FEATURE_ACME_FORMS'),
				switchedOff('acme', 'FEATURE_ACME_RECORDS'),
				{ ...switchedOff('acme', 'FEATURE_ACME_RECORDS'), organizationId: 'org-1', isEnabled: 1 },
				switchedOff('bluebird', 'FEATURE_ACME_FORMS'),
				{ ...switchedOff('bluebird', 'FEATURE_ACME_RECORDS'), isEnabled: 1 }
			]);
		});

		it('switches them off for more tenants than one statement holds', async () => {
			const tenants = Array.from({ length: 250 }, (_unused, index) => `('tenant-${index}')`);
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ${tenants.join(', ')}`);

			await seed();

			const rows = await toggles();
			expect(rows).toHaveLength(500);
			expect(new Set(rows.map(({ tenantId, code }) => `${tenantId}|${code}`)).size).toBe(500);
			expect(rows.every(({ isEnabled }) => isEnabled === 0)).toBe(true);
		});

		it('writes nothing when it runs again', async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
			await seed();
			const once = [await catalogue(), await toggles()];
			const query = jest.spyOn(queryRunner, 'query');

			await seed();

			expect(query.mock.calls.filter(([sql]) => isWrite(sql))).toEqual([]);
			expect([await catalogue(), await toggles()]).toEqual(once);
		});

		it('does nothing for a plugin without features', async () => {
			const query = jest.spyOn(queryRunner, 'query');

			await seed([]);

			expect(query).not.toHaveBeenCalled();
		});
	});

	describe('on PostgreSQL', () => {
		it("writes under the set's advisory lock, with numbered parameters and no named lock", async () => {
			const { queryRunner, statements } = runnerWithUndecidedTenant('postgres');

			await seedDefaultOffFeatures(queryRunner, ACME_LOCK, FEATURES);

			const writes = statements.filter(({ sql }) => isWrite(sql));
			const undecided = statements.find(({ sql }) => sql.includes('CROSS JOIN'));
			expect(statements[0]).toEqual(advisoryLockStatement(ACME_LOCK));
			expect(statements.some(({ sql }) => sql.includes('GET_LOCK'))).toBe(false);
			expect(writes.map(({ sql }) => sql)).toEqual([
				...CODES.map(
					() =>
						'INSERT INTO "feature" ("id", "name", "code", "description", "image", "link", "status", "icon") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
				),
				'INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ($1, $2, $3, false)'
			]);
			expect(writes[0].parameters.slice(1)).toEqual(Object.values(FEATURES[0]));
			expect(writes[2].parameters.slice(1)).toEqual(['acme', 'feature-1']);
			expect(undecided?.sql).toContain('"f"."code" IN ($1, $2)');
			expect(undecided?.parameters).toEqual(CODES);
		});
	});

	describe('on MySQL', () => {
		it("writes under the set's named lock for the database, released last", async () => {
			const { queryRunner, statements } = runnerWithUndecidedTenant('mysql');

			await seedDefaultOffFeatures(queryRunner, ACME_LOCK, FEATURES);

			const lockName = databaseScopedMysqlLockName(ACME_LOCK, RECORDED_MYSQL_DATABASE);
			expect(mysqlLockOf(statements)).toEqual({ taken: lockName, releasedLast: lockName, everyWriteHeld: true });
			expect(statements.filter(({ sql }) => isWrite(sql)).map(({ sql }) => sql)).toEqual([
				...CODES.map(
					() =>
						'INSERT INTO `feature` (`id`, `name`, `code`, `description`, `image`, `link`, `status`, `icon`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
				),
				'INSERT INTO `feature_organization` (`id`, `tenantId`, `featureId`, `isEnabled`) VALUES (?, ?, ?, 0)'
			]);
		});

		it('writes nothing when another process keeps the lock', async () => {
			const { queryRunner, statements } = runnerWithUndecidedTenant('mysql', { acquired: 0 });

			await expect(seedDefaultOffFeatures(queryRunner, ACME_LOCK, FEATURES)).rejects.toThrow(
				/Could not acquire the MySQL migration lock/
			);
			expect(statements.some(({ sql }) => isWrite(sql))).toBe(false);
		});
	});
});
