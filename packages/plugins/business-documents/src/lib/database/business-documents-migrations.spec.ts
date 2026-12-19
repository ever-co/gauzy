/**
 * The plugin's migration set, run on a real SQLite file database: the platform receives the set, oldest first,
 * running it twice adds the plugin's tables once, and each migration opens on the core helpers.
 */
// The core barrel boots the whole application graph; the set calls only the migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { createRoleTables } from '@gauzy/core/src/lib/database/testing/role-grant-step';
import { getMigrationsFromPlugins } from '@gauzy/plugin';
import { BusinessDocumentsPlugin } from '../business-documents.plugin';
import {
	BUSINESS_DOCUMENTS_MIGRATION_LOCK,
	startBusinessDocumentsMigration
} from './business-documents-migration-start';
import { BUSINESS_DOCUMENTS_MIGRATIONS } from './business-documents-migrations';
import { CreateBusinessDocumentIndexTables1791000070100 } from './migrations/1791000070100-CreateBusinessDocumentIndexTables';
import { CreateBusinessDocumentNumberingTables1791000070110 } from './migrations/1791000070110-CreateBusinessDocumentNumberingTables';
import { CreateBusinessDocumentControlTables1791000070120 } from './migrations/1791000070120-CreateBusinessDocumentControlTables';
import { CreateBusinessDocumentAutomationTables1791000070130 } from './migrations/1791000070130-CreateBusinessDocumentAutomationTables';
import { SeedBusinessDocumentsFeature1791000070190 } from './migrations/1791000070190-SeedBusinessDocumentsFeature';
import { SeedBusinessDocumentsRolePermissions1791000070195 } from './migrations/1791000070195-SeedBusinessDocumentsRolePermissions';
import {
	CREATE_FEATURE_ORGANIZATION_TABLE,
	CREATE_FEATURE_TABLE,
	CREATE_TENANT_TABLE
} from './testing/platform-feature-tables';

jest.setTimeout(60_000);

/** The set in run order: the tables first, then the flag row seed, then the grant step of the default permissions. */
const SET = [
	CreateBusinessDocumentIndexTables1791000070100,
	CreateBusinessDocumentNumberingTables1791000070110,
	CreateBusinessDocumentControlTables1791000070120,
	CreateBusinessDocumentAutomationTables1791000070130,
	SeedBusinessDocumentsFeature1791000070190,
	SeedBusinessDocumentsRolePermissions1791000070195
];

/** The tables the set creates. */
const PLUGIN_TABLES = [
	'business_document',
	'business_document_bulk_item',
	'business_document_change_set',
	'business_document_line',
	'business_document_line_rollup',
	'business_document_link',
	'business_document_number',
	'business_document_recurrence',
	'business_document_recurrence_run',
	'business_document_series',
	'business_document_tolerance',
	'business_document_totals'
];

/** A runner for a dialect this machine has no server for: it records each statement and its parameters. */
function recordingRunner(type: string): { queryRunner: QueryRunner; statements: unknown[][] } {
	const statements: unknown[][] = [];
	const queryRunner = {
		connection: { options: { type } },
		query: async (sql: string, parameters?: unknown[]) => {
			statements.push([sql, parameters]);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('business documents migration set', () => {
	let dir: string;
	let dataSource: DataSource;

	const tableNames = async (): Promise<string[]> => {
		const rows: Array<{ name: string }> = await dataSource.query(
			`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" NOT LIKE 'sqlite_%' ORDER BY "name"`
		);
		return rows.map((row) => row.name);
	};

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), 'business-documents-migrations-'));
	});

	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: join(dir, `${randomUUID()}.sqlite3`),
			migrations: BUSINESS_DOCUMENTS_MIGRATIONS,
			logging: false
		});
		await dataSource.initialize();
		await dataSource.query(CREATE_TENANT_TABLE);
		await dataSource.query(`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar)`);
		await dataSource.query(CREATE_FEATURE_TABLE);
		await dataSource.query(CREATE_FEATURE_ORGANIZATION_TABLE);
		await createRoleTables(dataSource);
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	it('hands its migrations to the platform, oldest first', () => {
		expect(getMigrationsFromPlugins([BusinessDocumentsPlugin])).toEqual(BUSINESS_DOCUMENTS_MIGRATIONS);
		expect(BUSINESS_DOCUMENTS_MIGRATIONS).toEqual(SET);
	});

	it('runs on SQLite, twice: the second run runs nothing and the plugin tables are added once', async () => {
		const before = await tableNames();

		const first = await dataSource.runMigrations({ transaction: 'each' });
		expect(first.map((migration) => migration.name)).toEqual(SET.map((migration) => migration.name));
		expect(await dataSource.runMigrations({ transaction: 'each' })).toEqual([]);
		expect(await dataSource.showMigrations()).toBe(false);

		const created = (await tableNames()).filter((name) => !before.includes(name));
		// The plugin's tables and TypeORM's own record of the migrations it ran.
		expect(created).toEqual([...PLUGIN_TABLES, 'migrations'].sort());
	});

	it('opens a migration on SQLite without a lock: one writer needs none', async () => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			const query = jest.spyOn(queryRunner, 'query');

			expect(await startBusinessDocumentsMigration(queryRunner)).toBe('sqlite');
			expect(query).not.toHaveBeenCalled();
		} finally {
			await queryRunner.release();
		}
	});

	it('waits for the other processes on PostgreSQL under the lock of this set, and takes none on MySQL', async () => {
		const postgres = recordingRunner('postgres');
		const mysql = recordingRunner('mysql');

		expect(await startBusinessDocumentsMigration(postgres.queryRunner)).toBe('postgres');
		expect(postgres.statements).toEqual([
			['SELECT pg_advisory_xact_lock(hashtext($1))', [BUSINESS_DOCUMENTS_MIGRATION_LOCK]]
		]);
		expect(await startBusinessDocumentsMigration(mysql.queryRunner)).toBe('mysql');
		expect(mysql.statements).toEqual([]);
	});

	it('keeps no copy of the core migration helpers', () => {
		expect(existsSync(join(__dirname, 'migration-helpers.ts'))).toBe(false);
	});
});
