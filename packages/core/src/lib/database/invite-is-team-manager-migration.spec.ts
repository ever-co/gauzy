import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { AddInviteIsTeamManager1791000038000 } from './migrations/1791000038000-AddInviteIsTeamManager';

/**
 * `invite.isTeamManager`, run for real on SQLite: it arrives nullable with `DEFAULT 0`, so every invitation sent before
 * it is accepted as a member one, as it was.
 */
const EXISTING = 'a0000000-0000-4000-8000-000000000001';
const SENT_AFTER = 'a0000000-0000-4000-8000-000000000002';

describe('invite.isTeamManager migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-invite-is-team-manager-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query(`CREATE TABLE "invite" ("id" varchar PRIMARY KEY NOT NULL, "email" varchar NOT NULL)`);
		await insertInvite(EXISTING);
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
			await new AddInviteIsTeamManager1791000038000()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	};

	async function insertInvite(id: string) {
		await dataSource.query(`INSERT INTO "invite" ("id", "email") VALUES (?, 'tomasz.nowak@example.com')`, [id]);
	}

	const column = async () => {
		const columns = (await dataSource.query('PRAGMA table_info(invite)')) as Array<{
			name: string;
			notnull: number;
			dflt_value: string | null;
			type: string;
		}>;
		return columns.find((it) => it.name === 'isTeamManager');
	};

	const isTeamManagerOf = async (id: string): Promise<number | null> => {
		const [row] = await dataSource.query(`SELECT "isTeamManager" AS "value" FROM "invite" WHERE "id" = ?`, [id]);
		return row.value;
	};

	it('adds the column nullable with DEFAULT 0, and an invitation sent before reads 0', async () => {
		await run('up');

		expect(await column()).toMatchObject({ type: 'boolean', notnull: 0, dflt_value: '0' });
		expect(await isTeamManagerOf(EXISTING)).toBe(0);
	});

	it('gives an invitation written without the column 0', async () => {
		await run('up');
		await insertInvite(SENT_AFTER);

		expect(await isTeamManagerOf(SENT_AFTER)).toBe(0);
	});

	it('is harmless when run twice', async () => {
		await run('up');
		await run('up');

		expect(await column()).toBeDefined();
	});

	it('keeps the column and every row on down, as the embedded dialect keeps its additive columns', async () => {
		await run('up');
		await run('down');

		expect(await column()).toBeDefined();
		expect(await isTeamManagerOf(EXISTING)).toBe(0);
	});
});
