/**
 * The plugin's migration set as a whole: the platform receives it with the plugin, a run on a real SQLite file database
 * adds the tables of the plugin and nothing else, and each migration of the set opens on the core migration helpers.
 */
// The core barrel boots the whole application graph; the plugin needs its decorators, helpers and three entities.
jest.mock('@gauzy/core', () => jest.requireActual('../testing/core-stand-in').CORE_STAND_IN);

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { createRoleTables } from '@gauzy/core/src/lib/database/testing/role-grant-step';
import { getMigrationsFromPlugins } from '@gauzy/plugin';
import { TimeOffPoliciesPlugin } from '../time-off-policies.plugin';
import { TIME_OFF_POLICIES_MIGRATION_LOCK, startTimeOffPoliciesMigration } from './time-off-policies-migration-start';
import { TIME_OFF_POLICIES_MIGRATIONS } from './time-off-policies-migrations';

jest.setTimeout(60_000);

/** The set in run order: the tables, the feature row seed, then the grant step of the default permissions. */
const SET_NAMES = [
	'CreateTimeOffLedgerAndAccrualTables1791000097100',
	'SeedTimeOffPoliciesFeature1791000097190',
	'SeedTimeOffPoliciesRolePermissions1791000097195'
];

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

describe('time-off policies migration set', () => {
	let directory: string;
	let dataSource: DataSource;

	const tableNames = async (): Promise<string[]> => {
		const rows: Array<{ name: string }> = await dataSource.query(
			`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" NOT LIKE 'sqlite_%' ORDER BY "name"`
		);
		return rows.map((row) => row.name);
	};

	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), 'time-off-policies-migrations-'));
	});

	afterAll(() => rmSync(directory, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: join(directory, `${randomUUID()}.sqlite3`),
			migrations: TIME_OFF_POLICIES_MIGRATIONS,
			logging: false
		});
		await dataSource.initialize();
		// The platform tables the feature row seed and the grant step write to, as the core migrations leave them.
		await dataSource.query(`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`);
		await dataSource.query(`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar)`);
		// The platform tables the plugin's own tables name.
		for (const table of ['employee', 'time_off_balance', 'time_off_policy']) {
			await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
		}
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

	it('hands its migrations to the platform with the plugin, in run order', () => {
		const timestamps = TIME_OFF_POLICIES_MIGRATIONS.map((migration) => Number(migration.name.slice(-13)));

		expect(getMigrationsFromPlugins([TimeOffPoliciesPlugin])).toEqual(TIME_OFF_POLICIES_MIGRATIONS);
		expect(TIME_OFF_POLICIES_MIGRATIONS.map((migration) => migration.name)).toEqual(SET_NAMES);
		expect(timestamps).toEqual([...timestamps].sort((left, right) => left - right));
	});

	it('runs on SQLite, twice, and adds its own tables beside those of the platform', async () => {
		const before = await tableNames();

		const firstRun = await dataSource.runMigrations({ transaction: 'each' });
		expect(firstRun.map((migration) => migration.name)).toEqual(SET_NAMES);
		expect(await dataSource.runMigrations({ transaction: 'each' })).toEqual([]);
		expect(await dataSource.showMigrations()).toBe(false);

		const added = (await tableNames()).filter((name) => !before.includes(name));
		// `migrations` is TypeORM's own record of the migrations it ran.
		expect(added).toEqual([
			'migrations',
			'time_off_accrual_line',
			'time_off_assignment_rule',
			'time_off_ledger_entry',
			'time_off_policy_assignment'
		]);
	});

	it('opens a migration on SQLite without a lock: one writer needs none', async () => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			const query = jest.spyOn(queryRunner, 'query');

			expect(await startTimeOffPoliciesMigration(queryRunner)).toBe('sqlite');
			expect(query).not.toHaveBeenCalled();
		} finally {
			await queryRunner.release();
		}
	});

	it('waits on PostgreSQL for the other processes under the lock of this set, and takes none on MySQL', async () => {
		const postgres = recordingRunner('postgres');
		const mysql = recordingRunner('mysql');

		expect(await startTimeOffPoliciesMigration(postgres.queryRunner)).toBe('postgres');
		expect(postgres.statements).toEqual([
			['SELECT pg_advisory_xact_lock(hashtext($1))', ['gauzy-time-off-policies:migrations']]
		]);
		expect(await startTimeOffPoliciesMigration(mysql.queryRunner)).toBe('mysql');
		expect(mysql.statements).toEqual([]);
		expect(TIME_OFF_POLICIES_MIGRATION_LOCK).toBe('gauzy-time-off-policies:migrations');
	});

	it('keeps no copy of the core migration helpers', () => {
		const ownHelpers = readdirSync(__dirname).filter((name) => name.includes('migration-helpers'));

		expect(ownHelpers).toEqual([]);
		expect(existsSync(join(__dirname, 'migrations', 'migration-helpers.ts'))).toBe(false);
	});
});
