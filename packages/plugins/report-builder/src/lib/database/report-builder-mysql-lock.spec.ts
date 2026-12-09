/**
 * The report builder's MySQL lock for its data steps, through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the lock
 * calls nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { createHash } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { reportBuilderMysqlLockName, withReportBuilderMysqlLock } from './report-builder-mysql-lock';

/** A runner on `type` that records each statement with its parameters and answers the lock as `acquired` says. */
function recordingRunner(type: 'postgres' | 'mysql' | 'better-sqlite3', acquired = 1) {
	const statements: Array<{ sql: string; parameters: unknown[] }> = [];
	const queryRunner = {
		connection: { options: { type } },
		query: async (sql: string, parameters: unknown[] = []) => {
			statements.push({ sql, parameters });
			if (sql.includes('DATABASE()')) {
				return [{ database: 'gauzy_acme' }];
			}
			if (sql.includes('GET_LOCK')) {
				return [{ acquired }];
			}
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('the report builder MySQL lock', () => {
	it('is named after the database, under 64 characters, so two databases on one server never wait for each other', () => {
		const acme = reportBuilderMysqlLockName('gauzy_acme');
		const globex = reportBuilderMysqlLockName('gauzy_globex');
		const digest = createHash('sha256').update('gauzy_acme').digest('hex');

		expect(acme).toBe(`gauzy-report-builder:migrations:${digest.slice(0, 31)}`);
		expect(acme.length).toBeLessThan(64);
		expect(globex).not.toBe(acme);
		expect(reportBuilderMysqlLockName('gauzy_acme')).toBe(acme);
	});

	it('runs the work on MySQL between taking and releasing the lock of the database in use', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');
		const lockName = reportBuilderMysqlLockName('gauzy_acme');

		const answer = await withReportBuilderMysqlLock(queryRunner, async () => {
			await queryRunner.query('INSERT INTO `report_category` VALUES (?)', ['platform']);
			return 'done';
		});

		expect(answer).toBe('done');
		expect(statements.map((statement) => statement.sql)).toEqual([
			'SELECT DATABASE() AS `database`',
			'SELECT GET_LOCK(?, ?) AS `acquired`',
			'INSERT INTO `report_category` VALUES (?)',
			'SELECT RELEASE_LOCK(?)'
		]);
		expect(statements[1].parameters[0]).toBe(lockName);
		expect(statements[3].parameters).toEqual([lockName]);
	});

	it('releases the lock when the work fails, and fails with its error', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await expect(
			withReportBuilderMysqlLock(queryRunner, async () => {
				throw new Error('Duplicate entry');
			})
		).rejects.toThrow('Duplicate entry');

		expect(statements[statements.length - 1].sql).toBe('SELECT RELEASE_LOCK(?)');
	});

	it('runs nothing when another process keeps the lock', async () => {
		const { queryRunner, statements } = recordingRunner('mysql', 0);
		const work = jest.fn(async () => undefined);

		await expect(withReportBuilderMysqlLock(queryRunner, work)).rejects.toThrow(
			/Could not acquire the MySQL migration lock gauzy-report-builder:migrations:/
		);

		expect(work).not.toHaveBeenCalled();
		expect(statements.some((statement) => statement.sql.includes('RELEASE_LOCK'))).toBe(false);
	});

	it.each(['postgres', 'better-sqlite3'] as const)(
		'runs the work at once on %s, with no named lock',
		async (type) => {
			const { queryRunner, statements } = recordingRunner(type);

			await withReportBuilderMysqlLock(queryRunner, async () => undefined);

			expect(statements).toEqual([]);
		}
	);
});
