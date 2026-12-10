import { DataSource, Migration, MigrationExecutor } from 'typeorm';
import {
	PENDING_MIGRATIONS_POLL_MS,
	describePendingMigrations,
	initializeOnceMigrationsAreApplied,
	listPendingMigrations,
	waitForAppliedMigrations
} from './pending-migrations';

/** A pending migration as TypeORM's executor lists it (only the name is read). */
const pendingMigration = (name: string) => ({ name }) as Migration;

/** Makes TypeORM's executor answer each look with the next list of pending names (the last one from then on). */
const pendingAnswers = (...looks: string[][]) => {
	let look = 0;
	return jest.spyOn(MigrationExecutor.prototype, 'getPendingMigrations').mockImplementation(async () => {
		const names = looks[Math.min(look, looks.length - 1)];
		look += 1;
		return names.map(pendingMigration);
	});
};

/** A stand-in data source: only what the executor's constructor reads, to name the `migrations` table. */
const fakeDataSource = (members: object = {}) =>
	({
		options: {},
		driver: { options: {}, database: undefined, buildTableName: (name: string) => name },
		...members
	}) as unknown as DataSource;

describe('pending migrations', () => {
	afterEach(() => jest.restoreAllMocks());

	describe('listPendingMigrations', () => {
		it('names the migrations the database has not recorded, in the order TypeORM would run them', async () => {
			const looks = pendingAnswers(['AddActivityIndex1790000021000', 'SeedPermissions1790000021100']);

			await expect(listPendingMigrations(fakeDataSource())).resolves.toEqual([
				'AddActivityIndex1790000021000',
				'SeedPermissions1790000021100'
			]);
			expect(looks).toHaveBeenCalledTimes(1);
		});

		it('answers an empty list when everything is applied', async () => {
			pendingAnswers([]);

			await expect(listPendingMigrations(fakeDataSource())).resolves.toEqual([]);
		});
	});

	describe('waitForAppliedMigrations', () => {
		it('returns at once, saying nothing, when nothing is pending', async () => {
			const looks = pendingAnswers([]);
			const messages: string[] = [];

			await waitForAppliedMigrations(fakeDataSource(), { pollMs: 1, log: (message) => messages.push(message) });

			expect(looks).toHaveBeenCalledTimes(1);
			expect(messages).toEqual([]);
		});

		it('looks again until another process has applied every migration, and runs none itself', async () => {
			const looks = pendingAnswers(['A1790000000001', 'B1790000000002'], ['B1790000000002'], []);
			const run = jest.spyOn(MigrationExecutor.prototype, 'executePendingMigrations');
			const messages: string[] = [];

			await waitForAppliedMigrations(fakeDataSource(), {
				pollMs: 1,
				reportMs: 0,
				log: (message) => messages.push(message)
			});

			expect(looks).toHaveBeenCalledTimes(3);
			expect(run).not.toHaveBeenCalled();
			expect(messages).toHaveLength(3);
			expect(messages[0]).toContain('Waiting for 2 pending database migrations (A1790000000001, B1790000000002)');
			expect(messages[0]).toContain('DB_MIGRATIONS_RUN=false');
			expect(messages[0]).toContain('node migration.js migration:run');
			expect(messages[1]).toContain('Waiting for 1 pending database migration (B1790000000002)');
			expect(messages[2]).toMatch(/^Database migrations are applied \(waited \d+ s\): starting\.$/);
		});

		it('says that it waits once, then only every reportMs', async () => {
			pendingAnswers(['A1790000000001'], ['A1790000000001'], ['A1790000000001'], []);
			const messages: string[] = [];

			await waitForAppliedMigrations(fakeDataSource(), {
				pollMs: 1,
				reportMs: 60_000,
				log: (message) => messages.push(message)
			});

			expect(messages.filter((message) => message.startsWith('Waiting for'))).toHaveLength(1);
		});

		it('fails when the database cannot be read, leaving the retry to the caller', async () => {
			jest.spyOn(MigrationExecutor.prototype, 'getPendingMigrations').mockRejectedValue(
				new Error('connection lost')
			);

			await expect(waitForAppliedMigrations(fakeDataSource(), { pollMs: 1 })).rejects.toThrow('connection lost');
		});

		it('looks every few seconds by default', () => {
			expect(PENDING_MIGRATIONS_POLL_MS).toBeGreaterThanOrEqual(1000);
			expect(PENDING_MIGRATIONS_POLL_MS).toBeLessThanOrEqual(30_000);
		});
	});

	describe('initializeOnceMigrationsAreApplied', () => {
		it('connects first, then waits, and leaves the data source open', async () => {
			pendingAnswers(['A1790000000001'], []);
			const order: string[] = [];
			const dataSource = fakeDataSource({
				initialize: async () => void order.push('initialize'),
				destroy: async () => void order.push('destroy')
			});

			await initializeOnceMigrationsAreApplied(dataSource, {
				pollMs: 1,
				log: () => order.push('wait')
			});

			expect(order).toEqual(['initialize', 'wait', 'wait']);
		});

		it('closes the data source when the wait fails, so a retry does not leave its pool behind', async () => {
			jest.spyOn(MigrationExecutor.prototype, 'getPendingMigrations').mockRejectedValue(
				new Error('connection lost')
			);
			const destroy = jest.fn(async () => undefined);
			const dataSource = fakeDataSource({ initialize: async () => undefined, destroy });

			await expect(initializeOnceMigrationsAreApplied(dataSource, { pollMs: 1 })).rejects.toThrow(
				'connection lost'
			);
			expect(destroy).toHaveBeenCalledTimes(1);
		});

		it('reports the wait failure even when closing fails too', async () => {
			jest.spyOn(MigrationExecutor.prototype, 'getPendingMigrations').mockRejectedValue(
				new Error('connection lost')
			);
			const dataSource = fakeDataSource({
				initialize: async () => undefined,
				destroy: async () => {
					throw new Error('already closed');
				}
			});

			await expect(initializeOnceMigrationsAreApplied(dataSource, { pollMs: 1 })).rejects.toThrow(
				'connection lost'
			);
		});

		it('does not wait when connecting fails', async () => {
			const looks = pendingAnswers([]);
			const dataSource = fakeDataSource({
				initialize: async () => {
					throw new Error('no route to host');
				}
			});

			await expect(initializeOnceMigrationsAreApplied(dataSource)).rejects.toThrow('no route to host');
			expect(looks).not.toHaveBeenCalled();
		});
	});

	describe('describePendingMigrations', () => {
		it('names up to five migrations and counts the rest', () => {
			expect(describePendingMigrations(['A'])).toBe('1 pending database migration (A)');
			expect(describePendingMigrations(['A', 'B', 'C', 'D', 'E'])).toBe(
				'5 pending database migrations (A, B, C, D, E)'
			);
			expect(describePendingMigrations(['A', 'B', 'C', 'D', 'E', 'F', 'G'])).toBe(
				'7 pending database migrations (A, B, C, D, E and 2 more)'
			);
		});
	});
});
