import { DataSource, DataSourceOptions, Logger } from 'typeorm';
import { CreateTermsNoticeSeenTable1791000095000 } from './migrations/1791000095000-CreateTermsNoticeSeenTable';

/**
 * Runs the migration against real databases: SQLite always, Postgres and MySQL when
 * `MIGRATION_TEST_POSTGRES_URL` / `MIGRATION_TEST_MYSQL_URL` point at an empty, disposable database.
 */
const TABLE = 'terms_notice_seen';

class RecordingLogger implements Logger {
	readonly queries: string[] = [];
	logQuery(query: string) {
		this.queries.push(query);
	}
	logQueryError() {}
	logQuerySlow() {}
	logSchemaBuild() {}
	logMigration() {}
	log() {}
}

const targets = [
	{ type: 'better-sqlite3' as const, database: ':memory:' },
	{ type: 'postgres' as const, url: process.env['MIGRATION_TEST_POSTGRES_URL'] },
	{ type: 'mysql' as const, url: process.env['MIGRATION_TEST_MYSQL_URL'] }
].filter((target): target is typeof target & DataSourceOptions => 'database' in target || !!target.url);

describe.each(targets)('CreateTermsNoticeSeenTable on $type', (target) => {
	const migration = new CreateTermsNoticeSeenTable1791000095000();
	const logger = new RecordingLogger();
	let dataSource: DataSource;

	beforeAll(async () => {
		jest.spyOn(console, 'log').mockImplementation();
		dataSource = await new DataSource({ ...target, logging: true, logger }).initialize();
	});

	afterAll(async () => {
		await dataSource?.destroy();
		jest.restoreAllMocks();
	});

	it('creates the table, takes it away and creates it again, with no other table named', async () => {
		const runner = dataSource.createQueryRunner();
		logger.queries.length = 0;

		await migration.up(runner);
		await migration.down(runner);
		await migration.up(runner);

		expect(logger.queries).toHaveLength(3);
		expect(logger.queries.every((query) => /^(CREATE|DROP) TABLE .terms_notice_seen./.test(query))).toBe(true);
		expect(logger.queries.join()).not.toMatch(/REFERENCES|FOREIGN KEY/i);

		const table = await runner.getTable(TABLE);
		expect(table?.primaryColumns.map(({ name }) => name).sort()).toEqual(['documentId', 'userId', 'version']);
		expect(table?.columns.map(({ name, isNullable }) => [name, isNullable]).sort()).toEqual([
			['documentId', false],
			['firstSeenAt', false],
			['tenantId', false],
			['userId', false],
			['version', false]
		]);

		await migration.down(runner);
		await expect(runner.hasTable(TABLE)).resolves.toBe(false);
		await runner.release();
	});

	it('holds one row per user, document and version, and keeps the first for insert-or-ignore', async () => {
		const runner = dataSource.createQueryRunner();
		await migration.up(runner);
		const insert = (userId: string, version: string, firstSeenAt = '2027-01-05 09:30:00.250') =>
			dataSource.createQueryBuilder().insert().into(TABLE).values({
				userId,
				version,
				documentId: 'tos:gauzy',
				tenantId: 'tenant',
				firstSeenAt
			});
		const rows = () => runner.query('SELECT * FROM terms_notice_seen');

		await insert('user-1', '1.2.0').execute();
		await insert('user-1', '1.3.0').execute();
		await insert('user-2', '1.2.0').execute();
		const first = await rows();

		await expect(insert('user-1', '1.2.0').execute()).rejects.toThrow();
		await insert('user-1', '1.2.0', '2027-02-05 09:30:00.250').orIgnore().execute();

		expect(first).toHaveLength(3);
		await expect(rows()).resolves.toEqual(first);

		await migration.down(runner);
		await runner.release();
	});
});
