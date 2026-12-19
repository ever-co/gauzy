/**
 * The run a cycle was billed by, on a real SQLite database, and spelled for MySQL and PostgreSQL through a runner that
 * records each statement.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { AddSubscriptionBillingOperationId1791000082160 } from './migrations/1791000082160-AddSubscriptionBillingOperationId';

const OPERATION = '00000000-0000-4000-8000-000000000901';

describe('AddSubscriptionBillingOperationId1791000082160', () => {
	beforeAll(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterAll(() => {
		jest.restoreAllMocks();
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;

		const columns = async (): Promise<string[]> =>
			(await dataSource.query(`PRAGMA table_info("subscription_billing")`)).map((row: { name: string }) => row.name);
		const indexes = async (): Promise<string[]> =>
			(await dataSource.query(`PRAGMA index_list("subscription_billing")`)).map((row: { name: string }) => row.name);

		beforeEach(async () => {
			dbPath = path.join(os.tmpdir(), `gauzy-subscription-run-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
			dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
			await dataSource.initialize();
			await dataSource.query(
				`CREATE TABLE "subscription_billing" ("id" varchar PRIMARY KEY NOT NULL, "subscriptionId" varchar NOT NULL, "amount" numeric(20,6) NOT NULL)`
			);
			await dataSource.query(
				`INSERT INTO "subscription_billing" ("id", "subscriptionId", "amount") VALUES ('cycle-1', 'subscription-1', '120')`
			);
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner.release();
			await dataSource.destroy();
			fs.rmSync(dbPath, { force: true });
		});

		it('adds an empty operationId to the existing cycles, and an index for the cycles of one run', async () => {
			await new AddSubscriptionBillingOperationId1791000082160().up(queryRunner);

			expect(await columns()).toContain('operationId');
			expect(await indexes()).toContain('IDX_subscription_billing_operation');

			const [cycle] = await dataSource.query(`SELECT "operationId", "amount" FROM "subscription_billing"`);
			expect(cycle.operationId).toBeNull();
			expect(Number(cycle.amount)).toBe(120);

			await dataSource.query(`UPDATE "subscription_billing" SET "operationId" = ? WHERE "id" = 'cycle-1'`, [OPERATION]);
			const recorded = await dataSource.query(`SELECT "id" FROM "subscription_billing" WHERE "operationId" = ?`, [OPERATION]);
			expect(recorded).toEqual([{ id: 'cycle-1' }]);
		});

		it('changes nothing when it runs twice, and removes only what it added when reverted', async () => {
			const migration = new AddSubscriptionBillingOperationId1791000082160();

			await migration.up(queryRunner);
			await migration.up(queryRunner);
			expect((await columns()).filter((name) => name === 'operationId')).toHaveLength(1);

			await migration.down(queryRunner);
			expect(await columns()).toEqual(['id', 'subscriptionId', 'amount']);
			expect(await indexes()).not.toContain('IDX_subscription_billing_operation');
			expect(await dataSource.query(`SELECT "id" FROM "subscription_billing"`)).toEqual([{ id: 'cycle-1' }]);

			await migration.up(queryRunner);
			expect(await columns()).toContain('operationId');
		});

		it('does nothing where the plugin never created its tables', async () => {
			await dataSource.query(`DROP TABLE "subscription_billing"`);

			await expect(new AddSubscriptionBillingOperationId1791000082160().up(queryRunner)).resolves.toBeUndefined();
		});
	});

	/** A runner for a dialect this machine has no server for: it records each statement and finds nothing there. */
	function recordingRunner(type: 'postgres' | 'mysql') {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			hasTable: async () => true,
			hasColumn: async () => false,
			getTable: async () => ({ indices: [] }),
			query: async (sql: string) => {
				statements.push(sql);
				return [];
			}
		} as unknown as QueryRunner;
		return { queryRunner, statements };
	}

	it('adds a uuid column and its index on PostgreSQL', async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await new AddSubscriptionBillingOperationId1791000082160().up(queryRunner);

		expect(statements).toEqual([
			`ALTER TABLE "subscription_billing" ADD COLUMN "operationId" uuid`,
			`CREATE INDEX "IDX_subscription_billing_operation" ON "subscription_billing" ("operationId")`
		]);
	});

	it('adds a nullable varchar column and its index on MySQL', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new AddSubscriptionBillingOperationId1791000082160().up(queryRunner);

		expect(statements).toEqual([
			'ALTER TABLE `subscription_billing` ADD COLUMN `operationId` varchar(36) NULL',
			'CREATE INDEX `IDX_subscription_billing_operation` ON `subscription_billing` (`operationId`)'
		]);
	});
});
