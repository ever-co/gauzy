/**
 * The plugin's migration set, handed over with the plugin and run by TypeORM on a real SQLite database whose feature
 * catalogue predates the plugin. The three dialects of the seeding step itself are core's own spec.
 */
// The core barrel boots the whole application graph; the set calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { getMigrationsFromPlugins } from '@gauzy/plugin';
import { CUSTOM_FIELDS_FEATURE_ROWS } from '../custom-fields.features';
import { CustomFieldsPlugin } from '../custom-fields.plugin';
import { CUSTOM_FIELDS_MIGRATION_LOCK } from './custom-fields-migration-lock';
import { CUSTOM_FIELDS_MIGRATIONS } from './custom-fields-migrations';

const NAMES = ['SeedCustomFieldsFeatures1791000030190'];

/** The timestamp a migration's name ends with. */
function timestampOf(name: string): number {
	return Number(name.slice(-13));
}

describe('custom fields migration set', () => {
	let directory: string;
	let dataSource: DataSource;

	const seeded = async () => ({
		catalogue: await dataSource.query(
			`SELECT "name", "code", "description", "image", "link", "status", "icon" FROM "feature" WHERE "code" LIKE 'FEATURE_CUSTOM_%' ORDER BY "code"`
		),
		toggles: await dataSource.query(
			`SELECT "fo"."tenantId", "f"."code", "fo"."organizationId", "fo"."isEnabled" FROM "feature_organization" "fo" JOIN "feature" "f" ON "f"."id" = "fo"."featureId" ORDER BY "fo"."tenantId", "f"."code"`
		)
	});

	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), 'custom-fields-migrations-'));
	});

	afterAll(() => rmSync(directory, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: join(directory, `${Date.now()}-${Math.random()}.sqlite3`),
			migrations: getMigrationsFromPlugins([CustomFieldsPlugin]),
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
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
	});

	afterEach(() => dataSource.destroy());

	it('hands its migrations to the platform with the plugin, oldest first, inside its own range of numbers', () => {
		const names = CUSTOM_FIELDS_MIGRATIONS.map(({ name }) => name);
		const timestamps = names.map(timestampOf);

		expect(getMigrationsFromPlugins([CustomFieldsPlugin])).toEqual(CUSTOM_FIELDS_MIGRATIONS);
		expect(names).toEqual(NAMES);
		expect(timestamps).toEqual([...timestamps].sort((left, right) => left - right));
		expect(timestamps.filter((timestamp) => timestamp < 1791000030100 || timestamp > 1791000030199)).toEqual([]);
	});

	it('adds both features to the catalogue, off for the tenant, and has nothing left to run a second time', async () => {
		const first = await dataSource.runMigrations();
		const once = await seeded();
		const second = await dataSource.runMigrations();

		expect(first.map(({ name }) => name)).toEqual(NAMES);
		expect(second).toEqual([]);
		expect(once).toEqual({
			catalogue: CUSTOM_FIELDS_FEATURE_ROWS,
			toggles: CUSTOM_FIELDS_FEATURE_ROWS.map(({ code }) => ({
				tenantId: 'acme',
				code,
				organizationId: null,
				isEnabled: 0
			}))
		});
	});

	it('changes nothing when each migration itself runs again, up or down', async () => {
		await dataSource.runMigrations();
		await dataSource.query(`UPDATE "feature_organization" SET "isEnabled" = 1`);
		const before = await seeded();
		const queryRunner = dataSource.createQueryRunner();

		try {
			for (const Migration of CUSTOM_FIELDS_MIGRATIONS) {
				await new Migration().up(queryRunner);
				await new Migration().down(queryRunner);
			}
		} finally {
			await queryRunner.release();
		}

		expect(await seeded()).toEqual(before);
	});

	it('waits on PostgreSQL for the other processes under the lock of this set', async () => {
		const statements: unknown[][] = [];
		const query = async (...statement: unknown[]) => {
			statements.push(statement);
			return [];
		};

		for (const Migration of CUSTOM_FIELDS_MIGRATIONS) {
			await new Migration().up({
				connection: { options: { type: 'postgres' } },
				query
			} as unknown as QueryRunner);
		}

		expect(CUSTOM_FIELDS_MIGRATION_LOCK).toBe('gauzy-custom-fields:migrations');
		expect(statements[0]).toEqual(['SELECT pg_advisory_xact_lock(hashtext($1))', [CUSTOM_FIELDS_MIGRATION_LOCK]]);
	});

	it('keeps no copy of the core migration helpers', () => {
		const files = readdirSync(__dirname, { recursive: true }).map(String);

		expect(files.filter((name) => name.includes('migration-helpers'))).toEqual([]);
	});
});
