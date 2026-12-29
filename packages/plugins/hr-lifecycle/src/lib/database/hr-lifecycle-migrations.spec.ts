/**
 * The plugin's migration set as the platform receives it: its order and timestamps, its lock, and the whole set on
 * one SQLite file database, where a second run writes nothing.
 */
// The core barrel boots the whole application graph; the plugin needs its decorators and migration helpers only.
jest.mock('@gauzy/core', () => jest.requireActual('../testing/hr-core-stand-in').hrCoreStandIn());

import 'reflect-metadata';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { createRoleTables } from '@gauzy/core/src/lib/database/testing/role-grant-step';
import { getMigrationsFromPlugins } from '@gauzy/plugin';
import { HrLifecyclePlugin } from '../hr-lifecycle.plugin';
import { recordStatements } from '../testing/hr-record-database';
import { HR_LIFECYCLE_MIGRATION_LOCK, startHrLifecycleMigration } from './hr-lifecycle-migration-start';
import { HR_LIFECYCLE_MIGRATIONS } from './hr-lifecycle-migrations';
import { HR_RECORD_TABLES } from './migrations/1791000095100-CreateHrRecordTables';

/** The core tables the set reads or references, besides the roles. */
const CORE_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "employee" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization_department" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization_position" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "skill" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "code" varchar NOT NULL, "description" varchar NOT NULL, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar)`,
	`CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1))`
];

const WRITE = /^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE)\b/i;

/** Runs the whole set as the platform does, one migration after the other; answers the writes it sent. */
async function runSet(dataSource: DataSource): Promise<string[]> {
	const statements = await recordStatements(dataSource, async (queryRunner) => {
		for (const Migration of HR_LIFECYCLE_MIGRATIONS) {
			await new Migration().up(queryRunner);
		}
	});
	return statements.filter((sql) => WRITE.test(sql));
}

function recordingRunner(type: string) {
	const statements: Array<[string, unknown[] | undefined]> = [];
	const query = async (sql: string, parameters?: unknown[]) => {
		statements.push([sql, parameters]);
		return [];
	};
	return { queryRunner: { connection: { options: { type } }, query } as unknown as QueryRunner, statements };
}

describe('HR lifecycle migrations', () => {
	it('reach the platform with the plugin, oldest first and inside the range reserved for them', () => {
		expect(getMigrationsFromPlugins([HrLifecyclePlugin])).toEqual(HR_LIFECYCLE_MIGRATIONS);
		const timestamps = HR_LIFECYCLE_MIGRATIONS.map((migration) => Number(migration.name.slice(-13)));
		expect(timestamps).toEqual([...timestamps].sort((left, right) => left - right));
		for (const timestamp of timestamps) {
			expect(timestamp).toBeGreaterThanOrEqual(1791000095100);
			expect(timestamp).toBeLessThanOrEqual(1791000095199);
		}
	});

	it('name each class after its file, so the platform records the timestamp of the file', () => {
		const files = readdirSync(join(__dirname, 'migrations')).filter((name) => /^\d+-\w+\.ts$/.test(name));
		const classNames = files.map((name) => name.replace(/^(\d+)-(\w+)\.ts$/, '$2$1'));

		expect(classNames.sort()).toEqual(HR_LIFECYCLE_MIGRATIONS.map((migration) => migration.name).sort());
		for (const Migration of HR_LIFECYCLE_MIGRATIONS) {
			expect(new Migration().name).toBe(Migration.name);
		}
	});

	it('take the lock of the set on PostgreSQL, and answer the dialect they write for', async () => {
		const postgres = recordingRunner('postgres');
		const mysql = recordingRunner('mysql');

		expect(await startHrLifecycleMigration(postgres.queryRunner)).toBe('postgres');
		expect(postgres.statements).toEqual([
			['SELECT pg_advisory_xact_lock(hashtext($1))', ['gauzy-hr-lifecycle:migrations']]
		]);
		expect(await startHrLifecycleMigration(mysql.queryRunner)).toBe('mysql');
		expect(mysql.statements).toEqual([]);
		expect(HR_LIFECYCLE_MIGRATION_LOCK).toBe('gauzy-hr-lifecycle:migrations');
	});

	describe('on one SQLite database', () => {
		let directory: string;
		let dataSource: DataSource;

		beforeAll(async () => {
			directory = mkdtempSync(join(tmpdir(), 'hr-lifecycle-migrations-'));
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: join(directory, 'set.sqlite3'),
				logging: false
			});
			await dataSource.initialize();
			await createRoleTables(dataSource);
			for (const statement of CORE_TABLES) {
				await dataSource.query(statement);
			}
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await dataSource.query(
				`INSERT INTO "role" ("id", "tenantId", "name") VALUES ('acme-EMPLOYEE', 'acme', 'EMPLOYEE')`
			);
		});

		afterAll(async () => {
			await dataSource?.destroy();
			rmSync(directory, { recursive: true, force: true });
		});

		it('create the tables empty, switch the feature off and grant the roles, and a second run writes nothing', async () => {
			await runSet(dataSource);

			for (const table of HR_RECORD_TABLES) {
				expect(await dataSource.query(`SELECT "id" FROM "${table.name}"`)).toEqual([]);
			}
			expect(await dataSource.query(`SELECT "tenantId", "isEnabled" FROM "feature_organization"`)).toEqual([
				{ tenantId: 'acme', isEnabled: 0 }
			]);
			expect(await dataSource.query(`SELECT "roleId", "permission", "enabled" FROM "role_permission"`)).toEqual([
				{ roleId: 'acme-EMPLOYEE', permission: 'HR_SELF_SERVICE', enabled: 1 }
			]);
			expect(await runSet(dataSource)).toEqual([]);
		});
	});
});
