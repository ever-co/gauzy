import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { AddTimeTrackingControls1791000094800 } from './migrations/1791000094800-AddTimeTrackingControls';

/**
 * The organization's time tracking controls and `time_slot.activityMeasured`, run for real on SQLite against a
 * minimal fixture of both tables: every existing organization keeps what the platform did before the settings, and
 * every existing slot reads as measured.
 */
const ORGANIZATION = 'f0000000-0000-4000-8000-000000000001';
const SLOT = 'f0000000-0000-4000-8000-000000000002';

type ColumnInfo = { name: string; notnull: number; dflt_value: string | null; type: string };

describe('time tracking controls migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-time-tracking-controls-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query(
			`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL)`
		);
		await dataSource.query(`CREATE TABLE "time_slot" ("id" varchar PRIMARY KEY NOT NULL, "overall" integer)`);
		await dataSource.query(`INSERT INTO "organization" ("id", "name") VALUES (?, 'Existing')`, [ORGANIZATION]);
		await dataSource.query(`INSERT INTO "time_slot" ("id", "overall") VALUES (?, 42)`, [SLOT]);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	const run = async (direction: 'up' | 'down') => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await new AddTimeTrackingControls1791000094800()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const column = async (table: string, name: string) => {
		const columns = (await dataSource.query(`PRAGMA table_info(${table})`)) as ColumnInfo[];
		return columns.find((it) => it.name === name);
	};

	it('adds the three settings with defaults that keep what every organization did before', async () => {
		await run('up');

		expect(await column('organization', 'timeFollowsTaskProject')).toMatchObject({
			type: 'boolean',
			notnull: 1,
			dflt_value: '0'
		});
		expect(await column('organization', 'allowWebTimer')).toMatchObject({ notnull: 1, dflt_value: '1' });
		expect(await column('organization', 'measureActivityLevel')).toMatchObject({ notnull: 1, dflt_value: '1' });
		const [existing] = await dataSource.query(
			`SELECT "timeFollowsTaskProject", "allowWebTimer", "measureActivityLevel" FROM "organization" WHERE "id" = ?`,
			[ORGANIZATION]
		);
		expect(existing).toEqual({ timeFollowsTaskProject: 0, allowWebTimer: 1, measureActivityLevel: 1 });
	});

	it('adds the slot mark nullable with no default, so every existing slot reads as measured', async () => {
		await run('up');

		expect(await column('time_slot', 'activityMeasured')).toMatchObject({
			type: 'boolean',
			notnull: 0,
			dflt_value: null
		});
		const [slot] = await dataSource.query(`SELECT "activityMeasured", "overall" FROM "time_slot" WHERE "id" = ?`, [
			SLOT
		]);
		expect(slot).toEqual({ activityMeasured: null, overall: 42 });
	});

	it('is harmless when run twice', async () => {
		await run('up');
		await run('up');

		expect(await column('organization', 'allowWebTimer')).toBeDefined();
		expect(await column('time_slot', 'activityMeasured')).toBeDefined();
	});

	it('drops only its columns, keeps the rows, and adds the columns again', async () => {
		await run('up');
		await run('down');

		for (const [table, name] of [
			['organization', 'timeFollowsTaskProject'],
			['organization', 'allowWebTimer'],
			['organization', 'measureActivityLevel'],
			['time_slot', 'activityMeasured']
		]) {
			expect(await column(table, name)).toBeUndefined();
		}
		expect(await dataSource.query(`SELECT "id", "name" FROM "organization"`)).toEqual([
			{ id: ORGANIZATION, name: 'Existing' }
		]);
		expect(await dataSource.query(`SELECT "id", "overall" FROM "time_slot"`)).toEqual([{ id: SLOT, overall: 42 }]);

		await run('down');
		await run('up');
		expect(await column('organization', 'measureActivityLevel')).toBeDefined();
	});

	it('leaves a database without the tables alone', async () => {
		await dataSource.query(`DROP TABLE "organization"`);
		await dataSource.query(`DROP TABLE "time_slot"`);

		await run('up');
		await run('down');

		expect(await dataSource.query(`SELECT name FROM sqlite_master WHERE type = 'table'`)).toEqual([]);
	});
});

describe('time tracking controls migration on PostgreSQL and MySQL, by its statements', () => {
	const recording = (type: 'postgres' | 'mysql') => {
		const queries: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			isTransactionActive: true,
			hasTable: async () => true,
			hasColumn: async () => false,
			query: async (sql: string) => {
				queries.push(sql);
				return [];
			}
		} as unknown as QueryRunner;
		return { queries, queryRunner };
	};

	it('takes the core lock and adds the columns with their defaults on PostgreSQL', async () => {
		const { queries, queryRunner } = recording('postgres');

		await new AddTimeTrackingControls1791000094800().up(queryRunner);

		expect(
			queries.filter((sql) => sql.startsWith('SELECT pg_advisory_xact_lock') || sql.startsWith('ALTER'))
		).toEqual([
			'SELECT pg_advisory_xact_lock(hashtext($1))',
			'ALTER TABLE "organization" ADD COLUMN "timeFollowsTaskProject" boolean NOT NULL DEFAULT false',
			'ALTER TABLE "organization" ADD COLUMN "allowWebTimer" boolean NOT NULL DEFAULT true',
			'ALTER TABLE "organization" ADD COLUMN "measureActivityLevel" boolean NOT NULL DEFAULT true',
			'ALTER TABLE "time_slot" ADD COLUMN "activityMeasured" boolean'
		]);
	});

	it('adds tinyint columns on MySQL', async () => {
		const { queries, queryRunner } = recording('mysql');

		await new AddTimeTrackingControls1791000094800().up(queryRunner);

		expect(queries.filter((sql) => sql.startsWith('ALTER'))).toEqual([
			'ALTER TABLE `organization` ADD COLUMN `timeFollowsTaskProject` tinyint NOT NULL DEFAULT 0',
			'ALTER TABLE `organization` ADD COLUMN `allowWebTimer` tinyint NOT NULL DEFAULT 1',
			'ALTER TABLE `organization` ADD COLUMN `measureActivityLevel` tinyint NOT NULL DEFAULT 1',
			'ALTER TABLE `time_slot` ADD COLUMN `activityMeasured` tinyint NULL'
		]);
	});
});
