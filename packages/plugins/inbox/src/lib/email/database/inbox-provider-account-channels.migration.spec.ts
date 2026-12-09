import 'reflect-metadata';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { INBOX_EMAIL_MIGRATIONS } from './inbox-email-migrations';
import { AddChannelsToInboxProviderAccount1791000033400 } from './migrations/1791000033400-AddChannelsToInboxProviderAccount';
import { CreateInboxProviderAccountTable1791000002400 } from './migrations/1791000002400-CreateInboxProviderAccountTable';

/**
 * `inbox_provider_account.channels` on a real SQLite database, after the table's own creation: an account made before
 * the column is an email account, a second run changes nothing, and the migration follows the table in the Inbox email
 * list so the column exists wherever the table does.
 */
describe('inbox_provider_account.channels migration', () => {
	let dataSource: DataSource;
	let dbPath: string;
	const migration = new AddChannelsToInboxProviderAccount1791000033400();

	const withRunner = async (work: (queryRunner: QueryRunner) => Promise<void>) => {
		const queryRunner = dataSource.createQueryRunner();
		try {
			await work(queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const channelColumns = async () =>
		(await dataSource.query(`PRAGMA table_info("inbox_provider_account")`)).filter(
			(column: { name: string }) => column.name === 'channels'
		);

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-inbox-channels-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
		await withRunner((queryRunner) => new CreateInboxProviderAccountTable1791000002400().up(queryRunner));
		await dataSource.query(
			`INSERT INTO "inbox_provider_account" ("id", "providerId", "name") VALUES ('acme-postmark', 'postmark', 'Acme mail')`
		);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it('is listed with the Inbox email migrations, after the table it changes', () => {
		const names = INBOX_EMAIL_MIGRATIONS.map((listed) => listed.name);

		expect(names.indexOf(AddChannelsToInboxProviderAccount1791000033400.name)).toBeGreaterThan(
			names.indexOf(CreateInboxProviderAccountTable1791000002400.name)
		);
	});

	it('makes every existing account an email account', async () => {
		await withRunner((queryRunner) => migration.up(queryRunner));

		expect(await dataSource.query(`SELECT "id", "channels" FROM "inbox_provider_account"`)).toEqual([
			{ id: 'acme-postmark', channels: 'EMAIL' }
		]);
	});

	it('gives a new account the email channel when none is stated', async () => {
		await withRunner((queryRunner) => migration.up(queryRunner));

		await dataSource.query(
			`INSERT INTO "inbox_provider_account" ("id", "providerId", "name") VALUES ('acme-resend', 'resend', 'Acme alerts')`
		);

		const [account] = await dataSource.query(
			`SELECT "channels" FROM "inbox_provider_account" WHERE "id" = 'acme-resend'`
		);
		expect(account.channels).toBe('EMAIL');
	});

	it('changes nothing when it runs again', async () => {
		await withRunner((queryRunner) => migration.up(queryRunner));
		await dataSource.query(`UPDATE "inbox_provider_account" SET "channels" = 'EMAIL,TEXT'`);

		await withRunner((queryRunner) => migration.up(queryRunner));

		expect(await channelColumns()).toHaveLength(1);
		expect(await dataSource.query(`SELECT "channels" FROM "inbox_provider_account"`)).toEqual([
			{ channels: 'EMAIL,TEXT' }
		]);
	});

	it('does nothing where the Inbox email table was never created', async () => {
		await dataSource.query('DROP TABLE "inbox_provider_account"');

		await expect(withRunner((queryRunner) => migration.up(queryRunner))).resolves.toBeUndefined();
	});
});
