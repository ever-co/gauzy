import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { AddInviteReminderSentAt1791000094210 } from './migrations/1791000094210-AddInviteReminderSentAt';

/**
 * `invite.reminderSentAt` and `invite.reminderClaimedAt`, run for real on SQLite: they arrive nullable with no default,
 * so no invitation sent before reads as reminded or claimed, and they can be dropped and added again.
 */
const EXISTING = 'a0000000-0000-4000-8000-000000000001';

describe('invite.reminderSentAt migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-invite-reminder-sent-at-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query(`CREATE TABLE "invite" ("id" varchar PRIMARY KEY NOT NULL, "email" varchar NOT NULL)`);
		await dataSource.query(`INSERT INTO "invite" ("id", "email") VALUES (?, 'marie@example.com')`, [EXISTING]);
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
			await new AddInviteReminderSentAt1791000094210()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	const column = async (name = 'reminderSentAt') => {
		const columns = (await dataSource.query('PRAGMA table_info(invite)')) as Array<{
			name: string;
			notnull: number;
			dflt_value: string | null;
			type: string;
		}>;
		return columns.find((it) => it.name === name);
	};

	it('adds the column nullable with no default, and an invitation sent before has no reminder', async () => {
		await run('up');

		expect(await column()).toMatchObject({ type: 'datetime', notnull: 0, dflt_value: null });
		const [row] = await dataSource.query(`SELECT "reminderSentAt" AS "value" FROM "invite" WHERE "id" = ?`, [
			EXISTING
		]);
		expect(row.value).toBeNull();
	});

	it('adds the claim of a reminder nullable with no default, and drops it with the rest', async () => {
		await run('up');

		expect(await column('reminderClaimedAt')).toMatchObject({ type: 'datetime', notnull: 0, dflt_value: null });

		await run('down');
		expect(await column('reminderClaimedAt')).toBeUndefined();
		expect(await column()).toBeUndefined();
	});

	it('adds the type an invitation was sent as nullable with no default, and drops it with the rest', async () => {
		await run('up');

		expect(await column('inviteType')).toMatchObject({ type: 'varchar', notnull: 0, dflt_value: null });

		await run('down');
		expect(await column('inviteType')).toBeUndefined();
	});

	it('is harmless when run twice', async () => {
		await run('up');
		await run('up');

		expect(await column()).toBeDefined();
	});

	it('drops only its column, keeps the invitations, and adds the column again', async () => {
		await run('up');
		await run('down');

		expect(await column()).toBeUndefined();
		expect(await dataSource.query(`SELECT "id", "email" FROM "invite"`)).toEqual([
			{ id: EXISTING, email: 'marie@example.com' }
		]);

		await run('down');
		await run('up');
		expect(await column()).toBeDefined();
	});

	it('leaves a database without the table alone', async () => {
		await dataSource.query(`DROP TABLE "invite"`);

		await run('up');
		await run('down');

		expect(await dataSource.query(`SELECT name FROM sqlite_master WHERE name = 'invite'`)).toEqual([]);
	});
});
