import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { AddReportCategoryFeatureKey1791000037900 } from './migrations/1791000037900-AddReportCategoryFeatureKey';

/**
 * `featureKey` on the report catalogue, run for real on SQLite against the two tables as they are today: the column is
 * added to both, every existing row keeps a null key, an up that runs again changes nothing, and down keeps the column
 * on the embedded dialect.
 */
describe('report catalogue feature key migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;
	const migration = new AddReportCategoryFeatureKey1791000037900();

	const run = async (step: 'up' | 'down') => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await migration[step](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const columnsOf = async (table: string): Promise<string[]> =>
		(await dataSource.query(`PRAGMA table_info("${table}")`)).map((row: { name: string }) => row.name);

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-report-feature-key-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query(
			'CREATE TABLE "report_category" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL)'
		);
		await dataSource.query(
			'CREATE TABLE "report" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "categoryId" varchar)'
		);
		await dataSource.query(`INSERT INTO "report_category" VALUES ('time-tracking', 'Time Tracking')`);
		await dataSource.query(`INSERT INTO "report" VALUES ('time-activity', 'Time & Activity', 'time-tracking')`);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it('adds the key to both tables and leaves every existing row without one', async () => {
		await run('up');

		expect(await columnsOf('report_category')).toContain('featureKey');
		expect(await columnsOf('report')).toContain('featureKey');
		expect(await dataSource.query(`SELECT "featureKey" FROM "report_category"`)).toEqual([{ featureKey: null }]);
		expect(await dataSource.query(`SELECT "featureKey" FROM "report"`)).toEqual([{ featureKey: null }]);
	});

	it('changes nothing when it runs again', async () => {
		await run('up');
		await dataSource.query(`UPDATE "report" SET "featureKey" = 'FEATURE_CRM_FORECASTING'`);

		await run('up');

		expect((await columnsOf('report')).filter((name) => name === 'featureKey')).toHaveLength(1);
		expect(await dataSource.query(`SELECT "featureKey" FROM "report"`)).toEqual([
			{ featureKey: 'FEATURE_CRM_FORECASTING' }
		]);
	});

	it('keeps the column on the embedded dialect when it is reverted', async () => {
		await run('up');

		await run('down');

		expect(await columnsOf('report')).toContain('featureKey');
	});
});
