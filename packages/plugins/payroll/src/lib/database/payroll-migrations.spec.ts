/**
 * The plugin's migration set before its first table: the platform receives it with the plugin, a run on a real
 * SQLite file database adds no table, and each migration of the set opens on the core migration helpers.
 */
// The core barrel boots the whole application graph; the set calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { createRoleTables } from '@gauzy/core/src/lib/database/testing/role-grant-step';
import { getMigrationsFromPlugins } from '@gauzy/plugin';
import { PayrollPlugin } from '../payroll.plugin';
import { PAYROLL_MIGRATION_LOCK, startPayrollMigration } from './payroll-migration-start';
import { PAYROLL_MIGRATIONS } from './payroll-migrations';

jest.setTimeout(60_000);

/** The set in run order: the feature row seed, then the grant step of the default permissions. */
const SET_NAMES = ['SeedPayrollFeature1791000098190', 'SeedPayrollRolePermissions1791000098195'];

/** A runner for a dialect without a server here: it records each statement with its parameters. */
function recordingRunner(type: string): { queryRunner: QueryRunner; statements: unknown[][] } {
	const statements: unknown[][] = [];
	const query = async (sql: string, parameters?: unknown[]) => {
		statements.push([sql, parameters]);
		return [];
	};
	const queryRunner = { connection: { options: { type } }, query } as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('payroll migration set', () => {
	let directory: string;
	let dataSource: DataSource;

	const tableNames = async (): Promise<string[]> => {
		const rows: Array<{ name: string }> = await dataSource.query(
			`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" NOT LIKE 'sqlite_%' ORDER BY "name"`
		);
		return rows.map((row) => row.name);
	};

	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), 'payroll-migrations-'));
	});

	afterAll(() => rmSync(directory, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: join(directory, `${randomUUID()}.sqlite3`),
			migrations: PAYROLL_MIGRATIONS,
			logging: false
		});
		await dataSource.initialize();
		// The platform tables the feature row seed and the grant step write to, as the core migrations leave them.
		await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
		await dataSource.query(`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar)`);
		await dataSource.query(
			`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "code" varchar NOT NULL, "description" varchar NOT NULL, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar)`
		);
		await dataSource.query(
			`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1))`
		);
		await createRoleTables(dataSource);
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	it('hands its migrations to the platform with the plugin: the feature row seed and the grant step, before the first table lands', () => {
		expect(getMigrationsFromPlugins([PayrollPlugin])).toEqual(PAYROLL_MIGRATIONS);
		expect(PAYROLL_MIGRATIONS.map((migration) => migration.name)).toEqual(SET_NAMES);
	});

	it('runs on SQLite, twice, and leaves every table as it was', async () => {
		const before = await tableNames();

		const firstRun = await dataSource.runMigrations({ transaction: 'each' });
		expect(firstRun.map((migration) => migration.name)).toEqual(SET_NAMES);
		expect(await dataSource.runMigrations({ transaction: 'each' })).toEqual([]);
		expect(await dataSource.showMigrations()).toBe(false);

		const added = (await tableNames()).filter((name) => !before.includes(name));
		// TypeORM's own record of the migrations it ran is the only table a run may add.
		expect(added).toEqual(['migrations']);
	});

	it('opens a migration on SQLite without a lock: one writer needs none', async () => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			const query = jest.spyOn(queryRunner, 'query');

			expect(await startPayrollMigration(queryRunner)).toBe('sqlite');
			expect(query).not.toHaveBeenCalled();
		} finally {
			await queryRunner.release();
		}
	});

	it('waits on PostgreSQL for the other processes under the lock of this set, and takes none on MySQL', async () => {
		const postgres = recordingRunner('postgres');
		const mysql = recordingRunner('mysql');

		expect(await startPayrollMigration(postgres.queryRunner)).toBe('postgres');
		expect(postgres.statements).toEqual([
			['SELECT pg_advisory_xact_lock(hashtext($1))', ['gauzy-payroll:migrations']]
		]);
		expect(await startPayrollMigration(mysql.queryRunner)).toBe('mysql');
		expect(mysql.statements).toEqual([]);
		expect(PAYROLL_MIGRATION_LOCK).toBe('gauzy-payroll:migrations');
	});

	it('keeps no copy of the core migration helpers', () => {
		const ownHelpers = readdirSync(__dirname).filter((name) => name.includes('migration-helpers'));

		expect(ownHelpers).toEqual([]);
		expect(existsSync(join(__dirname, 'migrations', 'migration-helpers.ts'))).toBe(false);
	});
});
