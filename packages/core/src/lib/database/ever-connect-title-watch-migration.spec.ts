import { DatabaseSync } from 'node:sqlite';
import type { QueryRunner } from 'typeorm';
import { EverConnectTitleWatch1791000094500 } from './migrations/1791000094500-EverConnectTitleWatch';

describe('Company SI title obligations', () => {
	it('creates only the short-lived metadata queue, idempotently', async () => {
		const db = new DatabaseSync(':memory:');
		try {
			const runner = {
				connection: { options: { type: 'sqlite' } },
				query: async (sql: string) => db.exec(sql)
			} as unknown as QueryRunner;
			const migration = new EverConnectTitleWatch1791000094500();
			await migration.up(runner);
			await migration.up(runner);
			const fields = db.prepare('PRAGMA table_info(ever_connect_title_watch)').all();
			expect(fields.map((f) => f.name)).toEqual([
				'id',
				'tenantId',
				'organizationId',
				'memberId',
				'source',
				'proof',
				'revision',
				'observedAt',
				'expiresAt',
				'dueAt',
				'state'
			]);
			expect(db.prepare('PRAGMA index_info(IDX_ever_connect_title_watch_due)').all()).toMatchObject([
				{ name: 'dueAt' }
			]);
		} finally {
			db.close();
		}
	});

	it.each(['postgres', 'mysql', 'mariadb'])('quotes the index and keeps creation repeatable for %s', async (type) => {
		const query = jest.fn();
		await new EverConnectTitleWatch1791000094500().up({
			connection: { options: { type } },
			isTransactionActive: true,
			query
		} as unknown as QueryRunner);
		const sql = query.mock.calls.map(([statement]) => statement).join(' ');
		expect(sql).toContain('CREATE TABLE IF NOT EXISTS');
		if (type === 'postgres') {
			expect(sql).toContain('pg_advisory_xact_lock');
			expect(sql).toContain('CREATE INDEX IF NOT EXISTS "IDX_ever_connect_title_watch_due"');
		} else {
			expect(sql).toContain('INDEX `IDX_ever_connect_title_watch_due` (`dueAt`)');
		}
	});
});
