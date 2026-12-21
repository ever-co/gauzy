/**
 * The Hubstaff migrations, run on a real SQLite database and spelled for PostgreSQL and MySQL through a runner that
 * records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migrations call nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { HUBSTAFF_SYNC_RUNS_FEATURE_ROW } from '../../hubstaff.features';
import { HUBSTAFF_MIGRATIONS } from '.';
import { CreateHubstaffSyncState1791000095310 } from './1791000095310-CreateHubstaffSyncState';
import { SeedHubstaffSyncRunsFeature1791000095320 } from './1791000095320-SeedHubstaffSyncRunsFeature';

/**
 * A runner for a dialect this machine has no server for: it records each statement with its parameters. It finds
 * the feature's catalogue row once a statement wrote it, and one live tenant without a toggle; nothing else.
 */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const parametersOf: unknown[][] = [];
	let featureWritten = false;
	const queryRunner = {
		connection: { options: { type, database: 'gauzy' } },
		hasTable: async () => false,
		query: async (sql: string, parameters: unknown[] = []) => {
			statements.push(sql);
			parametersOf.push(parameters);
			if (/GET_LOCK/.test(sql)) {
				return [{ acquired: 1 }];
			}
			if (/^INSERT INTO .feature. /.test(sql)) {
				featureWritten = true;
			}
			if (/^SELECT .id. FROM .feature. /.test(sql)) {
				return featureWritten ? [{ id: 'feature-1' }] : [];
			}
			return /FROM .tenant. /.test(sql) ? [{ tenantId: 'acme' }] : [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements, parametersOf };
}

describe('Hubstaff migrations', () => {
	let dataSource: DataSource;
	let queryRunner: QueryRunner;
	let dbPath: string;

	const columnsOf = async (table: string): Promise<string[]> =>
		(await dataSource.query(`PRAGMA table_xinfo("${table}")`)).map((row: { name: string }) => row.name);
	const indexesOf = async (table: string): Promise<string[]> =>
		(await dataSource.query(`PRAGMA index_list("${table}")`)).map((row: { name: string }) => row.name);
	const schema = async (): Promise<string[]> =>
		(await dataSource.query(`SELECT type || ' ' || name || ' ' || COALESCE(sql, '') AS entry FROM sqlite_master ORDER BY type, name`)).map(
			(row: { entry: string }) => row.entry
		);

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-hubstaff-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = ON');
		await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)');
		await dataSource.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query('CREATE TABLE "integration_tenant" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query(
			'CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar, "code" varchar UNIQUE, "description" varchar, "image" varchar, "link" varchar, "status" varchar, "icon" varchar)'
		);
		await dataSource.query(
			'CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "featureId" varchar, "isEnabled" boolean, "deletedAt" datetime)'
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

	it('are registered with the plugin, oldest first', () => {
		expect(HUBSTAFF_MIGRATIONS).toEqual([CreateHubstaffSyncState1791000095310, SeedHubstaffSyncRunsFeature1791000095320]);
	});

	describe('CreateHubstaffSyncState1791000095310', () => {
		it('creates the sync state table with the tenant base columns, its options and one row per connection', async () => {
			await new CreateHubstaffSyncState1791000095310().up(queryRunner);

			expect(await columnsOf('hubstaff_sync_state')).toEqual(
				expect.arrayContaining([
					'id',
					'tenantId',
					'organizationId',
					'deletedAt',
					'integrationId',
					'syncMode',
					'updateMarginHours',
					'fullRunEveryDays',
					'linkClientsByName',
					'linkClientsConfirmedAt',
					'timeWatermark',
					'lastFullRunAt',
					'hubstaffOrganizationId',
					'lastRunId',
					'authorizationState',
					'tokenExpiresAt'
				])
			);
			expect(await indexesOf('hubstaff_sync_state')).toEqual(
				expect.arrayContaining(['UQ_hubstaff_sync_state_integration', 'IDX_hubstaff_sync_state_tenant'])
			);
		});

		it('stores the defaults, keeps one row per connection, and goes with its connection', async () => {
			await new CreateHubstaffSyncState1791000095310().up(queryRunner);
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await dataSource.query(`INSERT INTO "integration_tenant" ("id") VALUES ('connection-1')`);
			await dataSource.query(
				`INSERT INTO "hubstaff_sync_state" ("id", "tenantId", "integrationId") VALUES ('state-1', 'acme', 'connection-1')`
			);

			const [row] = await dataSource.query(`SELECT * FROM "hubstaff_sync_state"`);
			expect(row).toEqual(
				expect.objectContaining({
					syncMode: 'RANGE',
					updateMarginHours: 48,
					fullRunEveryDays: 7,
					linkClientsByName: 0,
					authorizationState: 'OK'
				})
			);
			await expect(
				dataSource.query(
					`INSERT INTO "hubstaff_sync_state" ("id", "tenantId", "integrationId") VALUES ('state-2', 'acme', 'connection-1')`
				)
			).rejects.toThrow(/UNIQUE/);

			await dataSource.query(`DELETE FROM "integration_tenant" WHERE "id" = 'connection-1'`);
			expect(await dataSource.query(`SELECT * FROM "hubstaff_sync_state"`)).toEqual([]);
		});

		it('changes nothing when run again, and down drops the table only', async () => {
			const migration = new CreateHubstaffSyncState1791000095310();
			await migration.up(queryRunner);
			const once = await schema();

			await migration.up(queryRunner);
			expect(await schema()).toEqual(once);

			await migration.down(queryRunner);
			expect(await queryRunner.hasTable('hubstaff_sync_state')).toBe(false);
			expect(await queryRunner.hasTable('integration_tenant')).toBe(true);
		});

		it('is spelled for PostgreSQL and MySQL, under the plugin lock, with its foreign keys', async () => {
			for (const type of ['postgres', 'mysql'] as const) {
				const { queryRunner: recording, statements } = recordingRunner(type);

				await new CreateHubstaffSyncState1791000095310().up(recording);

				const ddl = statements.join('\n');
				expect(ddl).toMatch(/CREATE TABLE IF NOT EXISTS .hubstaff_sync_state./);
				expect(ddl).toMatch(/CREATE UNIQUE INDEX .UQ_hubstaff_sync_state_integration./);
				expect(ddl).toMatch(/FK_hubstaff_sync_state_integration.*REFERENCES .integration_tenant.*ON DELETE CASCADE/);
				if (type === 'postgres') {
					expect(statements[0]).toMatch(/pg_advisory_xact_lock/);
				}
			}
		});
	});

	describe('SeedHubstaffSyncRunsFeature1791000095320', () => {
		const toggles = () =>
			dataSource.query(`SELECT "tenantId", "isEnabled" FROM "feature_organization" ORDER BY "tenantId"`);

		beforeEach(async () => {
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('globex')`);
			await dataSource.query(`INSERT INTO "tenant" ("id", "deletedAt") VALUES ('gone', '2026-01-01')`);
		});

		it('writes the catalogue row and switches the feature off for every live tenant', async () => {
			await new SeedHubstaffSyncRunsFeature1791000095320().up(queryRunner);

			const features = await dataSource.query(`SELECT "code", "name" FROM "feature"`);
			expect(features).toEqual([{ code: 'FEATURE_HUBSTAFF_SYNC_RUNS', name: HUBSTAFF_SYNC_RUNS_FEATURE_ROW.name }]);
			expect(await toggles()).toEqual([
				{ tenantId: 'acme', isEnabled: 0 },
				{ tenantId: 'globex', isEnabled: 0 }
			]);
		});

		it('leaves a toggle a tenant set as it is, and writes nothing when run again', async () => {
			await dataSource.query(
				`INSERT INTO "feature" ("id", "code", "name") VALUES ('feature-1', 'FEATURE_HUBSTAFF_SYNC_RUNS', 'Hubstaff sync runs')`
			);
			await dataSource.query(
				`INSERT INTO "feature_organization" ("id", "tenantId", "featureId", "isEnabled") VALUES ('toggle-1', 'acme', 'feature-1', 1)`
			);
			const migration = new SeedHubstaffSyncRunsFeature1791000095320();

			await migration.up(queryRunner);
			await migration.up(queryRunner);

			expect(await dataSource.query(`SELECT "id" FROM "feature"`)).toEqual([{ id: 'feature-1' }]);
			expect(await toggles()).toEqual([
				{ tenantId: 'acme', isEnabled: 1 },
				{ tenantId: 'globex', isEnabled: 0 }
			]);
		});

		it('writes the row and an off toggle for each live tenant under the plugin lock on PostgreSQL and MySQL', async () => {
			for (const type of ['postgres', 'mysql'] as const) {
				const { queryRunner: recording, statements, parametersOf } = recordingRunner(type);

				await new SeedHubstaffSyncRunsFeature1791000095320().up(recording);

				// The catalogue row, then the live tenant's toggle of that row, off
				const row = statements.findIndex((sql) => /^INSERT INTO .feature. /.test(sql));
				const toggle = statements.findIndex((sql) => /^INSERT INTO .feature_organization. /.test(sql));
				expect(row).toBeGreaterThan(-1);
				expect(toggle).toBeGreaterThan(row);
				expect(parametersOf[toggle]).toEqual([expect.any(String), 'acme', 'feature-1']);
				expect(statements[toggle]).toMatch(type === 'postgres' ? /, false\)$/ : /, 0\)$/);
				if (type === 'postgres') {
					// Held to the end of the migration's transaction
					expect(statements[0]).toMatch(/pg_advisory_xact_lock/);
				} else {
					const locked = statements.findIndex((sql) => /GET_LOCK/.test(sql));
					const released = statements.findIndex((sql) => /RELEASE_LOCK/.test(sql));
					expect(locked).toBeGreaterThan(-1);
					expect(locked).toBeLessThan(row);
					expect(released).toBeGreaterThan(toggle);
				}
			}
		});
	});
});
