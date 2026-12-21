import { DataSource, Logger } from 'typeorm';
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
	{ type: 'better-sqlite3', database: ':memory:' },
	{ type: 'postgres', url: process.env['MIGRATION_TEST_POSTGRES_URL'] },
	{ type: 'mysql', url: process.env['MIGRATION_TEST_MYSQL_URL'] }
].filter(({ database, url }) => database || url);

describe.each(targets)('CreateTermsNoticeSeenTable on $type', (target) => {
	const migration = new CreateTermsNoticeSeenTable1791000095000();
	const logger = new RecordingLogger();
	let dataSource: DataSource;

	beforeAll(async () => {
		jest.spyOn(console, 'log').mockImplementation();
		dataSource = await new DataSource({ ...target, logging: true, logger } as never).initialize();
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

	it('holds one row per user, document and version', async () => {
		const runner = dataSource.createQueryRunner();
		await migration.up(runner);
		const add = (userId: string, version: string) =>
			dataSource
				.createQueryBuilder()
				.insert()
				.into(TABLE)
				.values({
					userId,
					version,
					documentId: 'tos:gauzy',
					tenantId: 'tenant',
					firstSeenAt: '2027-01-05 09:30:00.250'
				})
				.execute();

		await add('user-1', '1.2.0');
		await add('user-1', '1.3.0');
		await add('user-2', '1.2.0');

		await expect(add('user-1', '1.2.0')).rejects.toThrow();

		await migration.down(runner);
		await runner.release();
	});
});
