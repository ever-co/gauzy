/**
 * The plugin's migration set: the platform receives it with the plugin, each migration of the set opens on the core
 * migration helpers, and the set keeps no copy of them.
 */
// The core barrel boots the whole application graph; the set calls only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import { getMigrationsFromPlugins } from '@gauzy/plugin';
import { AdvancedAccessPlugin } from '../advanced-access.plugin';
import { ADVANCED_ACCESS_MIGRATION_LOCK, startAdvancedAccessMigration } from './advanced-access-migration-start';
import { ADVANCED_ACCESS_MIGRATIONS } from './advanced-access-migrations';

jest.setTimeout(60_000);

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

/** Whether a migration's timestamp lies inside the range the plugin owns. */
function isInRange(name: string): boolean {
	const timestamp = Number(/(\d{13})$/.exec(name)?.[1]);
	const afterStart = timestamp >= 1791000039100;
	const beforeEnd = timestamp <= 1791000039199;
	return afterStart && beforeEnd;
}

describe('advanced access migration set', () => {
	let directory: string;

	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), 'advanced-access-migrations-'));
	});

	afterAll(() => rmSync(directory, { recursive: true, force: true }));

	it('hands its migrations to the platform with the plugin, oldest first', () => {
		const names = ADVANCED_ACCESS_MIGRATIONS.map((migration) => migration.name);

		expect(getMigrationsFromPlugins([AdvancedAccessPlugin])).toEqual(ADVANCED_ACCESS_MIGRATIONS);
		expect(names).toEqual(['SeedAdvancedAccessFeatures1791000039190']);
	});

	it('numbers every migration inside the range of the plugin', () => {
		const outOfRange = ADVANCED_ACCESS_MIGRATIONS.map((migration) => migration.name).filter(
			(name) => !isInRange(name)
		);

		expect(outOfRange).toEqual([]);
	});

	it('opens a migration on SQLite without a lock: one writer needs none', async () => {
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database: join(directory, `${randomUUID()}.sqlite3`),
			logging: false
		});
		await dataSource.initialize();
		const queryRunner = dataSource.createQueryRunner();
		try {
			const query = jest.spyOn(queryRunner, 'query');

			expect(await startAdvancedAccessMigration(queryRunner)).toBe('sqlite');
			expect(query).not.toHaveBeenCalled();
		} finally {
			await queryRunner.release();
			await dataSource.destroy();
		}
	});

	it('waits on PostgreSQL for the other processes under the lock of this set, and takes none on MySQL', async () => {
		const postgres = recordingRunner('postgres');
		const mysql = recordingRunner('mysql');

		expect(await startAdvancedAccessMigration(postgres.queryRunner)).toBe('postgres');
		expect(postgres.statements).toEqual([
			['SELECT pg_advisory_xact_lock(hashtext($1))', ['gauzy-advanced-access:migrations']]
		]);
		expect(await startAdvancedAccessMigration(mysql.queryRunner)).toBe('mysql');
		expect(mysql.statements).toEqual([]);
		expect(ADVANCED_ACCESS_MIGRATION_LOCK).toBe('gauzy-advanced-access:migrations');
	});

	it('keeps no copy of the core migration helpers', () => {
		const ownHelpers = readdirSync(__dirname).filter((name) => name.includes('migration-helpers'));

		expect(ownHelpers).toEqual([]);
		expect(existsSync(join(__dirname, 'migrations', 'migration-helpers.ts'))).toBe(false);
	});
});
