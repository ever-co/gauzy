import { UpdateChangelogOpenSourceWording1799712000000 } from './migrations/1799712000000-UpdateChangelogOpenSourceWording';

const OLD_TEXT = 'AGPL-licensed and free to self-host, with documentation covering every feature.';
const NEW_TEXT = 'Open source under Apache 2.0 and free to self-host, with documentation covering every feature.';

/** A query runner that records what it is asked. Without the table, every statement fails as Postgres makes it fail. */
function runner(type: string, hasChangelog: boolean) {
	return {
		connection: { options: { type } },
		hasTable: jest.fn(async () => hasChangelog),
		query: jest.fn(async (_sql: string, _params?: unknown[]) => {
			if (!hasChangelog) {
				throw Object.assign(new Error('relation "changelog" does not exist'), { code: '42P01' });
			}
			return [];
		})
	};
}

describe('UpdateChangelogOpenSourceWording1799712000000', () => {
	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	it('sends no statement when the changelog table is missing, so the transaction of the migration stays usable', async () => {
		const queryRunner = runner('postgres', false);
		await new UpdateChangelogOpenSourceWording1799712000000().up(queryRunner as never);
		expect(queryRunner.query).not.toHaveBeenCalled();
	});

	it.each([
		['postgres', 'UPDATE "changelog" SET "content" = $1 WHERE "title" = $2 AND "content" = $3'],
		['sqlite', 'UPDATE "changelog" SET "content" = ? WHERE "title" = ? AND "content" = ?'],
		['better-sqlite3', 'UPDATE "changelog" SET "content" = ? WHERE "title" = ? AND "content" = ?'],
		['mysql', 'UPDATE `changelog` SET `content` = ? WHERE `title` = ? AND `content` = ?']
	])('changes only the card that still has the seeded text on %s, and changes it back', async (type, sql) => {
		const queryRunner = runner(type, true);
		const migration = new UpdateChangelogOpenSourceWording1799712000000();
		await migration.up(queryRunner as never);
		await migration.down(queryRunner as never);
		expect(queryRunner.query.mock.calls).toEqual([
			[sql, [NEW_TEXT, 'Open source, your way', OLD_TEXT]],
			[sql, [OLD_TEXT, 'Open source, your way', NEW_TEXT]]
		]);
	});
});
