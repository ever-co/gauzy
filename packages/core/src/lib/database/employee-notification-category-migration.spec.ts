import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { AddCategoryToEmployeeNotification1791000032300 } from './migrations/1791000032300-AddCategoryToEmployeeNotification';
import { AddEmployeeNotificationCategoryIndex1791000032310 } from './migrations/1791000032310-AddEmployeeNotificationCategoryIndex';

/**
 * `employee_notification.category` and its index, run for real on SQLite against a minimal fixture of the table, and
 * against fake Postgres and MySQL runners for the statements each dialect gets: the column arrives nullable with no
 * default, nothing is backfilled, every notification filed before reads exactly as it did, and on Postgres the index
 * is built CONCURRENTLY, outside a transaction, so no write to the table waits for it.
 */
const INDEX = 'IDX_employee_notification_receiver_category_read';
const ASSIGNMENT = 'a0000000-0000-4000-8000-000000000001';
const MENTION = 'a0000000-0000-4000-8000-000000000002';
const TENANT = 't0000000-0000-4000-8000-000000000001';
const MARIE = 'e0000000-0000-4000-8000-000000000001';

const POSTGRES_CREATE = `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${INDEX}" ON "employee_notification" ("tenantId", "receiverEmployeeId", "category", "isRead")`;

/** The two migrations in the order a run applies them; a revert undoes them the other way round. */
function migrations() {
	return [
		new AddCategoryToEmployeeNotification1791000032300(),
		new AddEmployeeNotificationCategoryIndex1791000032310()
	];
}

describe('employee_notification category migrations on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-employee-notification-category-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query(
			'CREATE TABLE "employee_notification" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "title" varchar, "message" varchar, "type" integer, "isRead" boolean NOT NULL DEFAULT (0), "entity" varchar NOT NULL, "entityId" varchar NOT NULL, "receiverEmployeeId" varchar, "sentByEmployeeId" varchar, "metadata" text)'
		);
		await dataSource.query(
			`INSERT INTO "employee_notification" ("id", "tenantId", "organizationId", "title", "message", "type", "isRead", "entity", "entityId", "receiverEmployeeId", "sentByEmployeeId", "metadata") VALUES (?, ?, 'o1', 'Paul assigned you to the Task "Acme launch"', NULL, 1, 0, 'Task', 'k1', ?, 'e2', NULL), (?, ?, 'o1', 'Paul mentioned you', 'See the plan', 3, 1, 'Task', 'k2', ?, NULL, '{"board":{"name":"Plan"}}')`,
			[ASSIGNMENT, TENANT, MARIE, MENTION, TENANT, MARIE]
		);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	const columns = async () =>
		(await dataSource.query('PRAGMA table_info(employee_notification)')) as Array<{
			name: string;
			notnull: number;
			dflt_value: string | null;
			type: string;
		}>;

	const indexColumns = async (): Promise<string[] | undefined> => {
		const indexes = (await dataSource.query('PRAGMA index_list(employee_notification)')) as Array<{ name: string }>;
		if (!indexes.some((index) => index.name === INDEX)) {
			return undefined;
		}
		const indexed = (await dataSource.query(`PRAGMA index_info(${INDEX})`)) as Array<{
			seqno: number;
			name: string;
		}>;
		return indexed.sort((left, right) => left.seqno - right.seqno).map((column) => column.name);
	};

	const rows = async () => await dataSource.query(`SELECT * FROM "employee_notification" ORDER BY "id"`);

	const run = async (direction: 'up' | 'down') => {
		const ordered = migrations();
		if (direction === 'down') {
			ordered.reverse();
		}
		const queryRunner = dataSource.createQueryRunner();
		try {
			for (const migration of ordered) {
				await migration[direction](queryRunner);
			}
		} finally {
			await queryRunner.release();
		}
	};

	it('adds a nullable category with no default, and every existing row reads as it did', async () => {
		const before = await rows();

		await run('up');

		expect((await columns()).find((column) => column.name === 'category')).toEqual(
			expect.objectContaining({ type: expect.stringMatching(/^varchar\(64\)$/i), notnull: 0, dflt_value: null })
		);
		expect(await rows()).toEqual(before.map((row: Record<string, unknown>) => ({ ...row, category: null })));
	});

	it('indexes the tenant, the receiver, the category and the read state, in that order', async () => {
		await run('up');

		expect(await indexColumns()).toEqual(['tenantId', 'receiverEmployeeId', 'category', 'isRead']);
		const plan = (await dataSource.query(
			`EXPLAIN QUERY PLAN SELECT COUNT(*) FROM "employee_notification" WHERE "tenantId" = ? AND "receiverEmployeeId" = ? AND "category" = ? AND "isRead" = 0`,
			[TENANT, MARIE, 'time-off.request']
		)) as Array<{ detail: string }>;
		expect(plan.map((step) => step.detail).join(' ')).toContain(INDEX);
	});

	it('runs up twice, down and up again: a no-op the second time, the index dropped and the column kept on down', async () => {
		await run('up');
		await expect(run('up')).resolves.toBeUndefined();
		expect((await columns()).filter((column) => column.name === 'category')).toHaveLength(1);

		await run('down');
		expect(await indexColumns()).toBeUndefined();
		expect((await columns()).map((column) => column.name)).toContain('category');

		await expect(run('up')).resolves.toBeUndefined();
		expect(await indexColumns()).toEqual(['tenantId', 'receiverEmployeeId', 'category', 'isRead']);
		expect(await dataSource.query(`SELECT COUNT(*) AS "count" FROM "employee_notification"`)).toEqual([
			{ count: 2 }
		]);
	});

	it('changes nothing when the table is not there', async () => {
		await dataSource.query('DROP TABLE "employee_notification"');

		await expect(run('up')).resolves.toBeUndefined();
		await expect(run('down')).resolves.toBeUndefined();
	});

	it('builds the index outside a transaction, as a concurrent Postgres build needs, and the column inside one', () => {
		expect(new AddEmployeeNotificationCategoryIndex1791000032310().transaction).toBe(false);
		expect(new AddCategoryToEmployeeNotification1791000032300()).not.toHaveProperty('transaction');
	});
});

/**
 * A Postgres or MySQL runner that answers the column and index probes from what its DDL created, answers the
 * Postgres index validity read with `pgIndex`, and records the DDL it was given.
 */
function fakeRunner(
	type: 'postgres' | 'mysql',
	existing: { columns?: string[]; indexes?: string[]; pgIndex?: Array<{ valid: boolean }> } = {}
) {
	const columns = new Set(existing.columns ?? []);
	const indexes = new Set(existing.indexes ?? []);
	const ddl: string[] = [];
	const answer = (present: boolean) => {
		if (present) {
			return [{ present: 1 }];
		}
		return [];
	};
	const query = async (sql: string, parameters: string[] = []) => {
		const statement = sql.replace(/\s+/g, ' ').trim();
		if (/FROM pg_class/.test(statement)) {
			return existing.pgIndex ?? [];
		}
		if (/information_schema\.columns/i.test(statement)) {
			return answer(columns.has(parameters[1]));
		}
		if (/pg_indexes|information_schema\.STATISTICS/i.test(statement)) {
			return answer(indexes.has(parameters[1]));
		}
		if (/^(ALTER|CREATE|DROP)/.test(statement)) {
			ddl.push(statement);
		}
		if (/ADD COLUMN/.test(statement)) {
			columns.add('category');
		}
		if (/DROP COLUMN/.test(statement)) {
			columns.delete('category');
		}
		if (/^CREATE INDEX/.test(statement)) {
			indexes.add(INDEX);
		}
		if (/^DROP INDEX/.test(statement)) {
			indexes.delete(INDEX);
		}
		return [];
	};
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		hasTable: async () => true,
		query
	} as unknown as QueryRunner;
	return { ddl, queryRunner };
}

/** Marks a fake runner as running inside a transaction block (a rollback, or the `all` transaction mode). */
function inTransaction(queryRunner: QueryRunner): QueryRunner {
	(queryRunner as unknown as { isTransactionActive: boolean }).isTransactionActive = true;
	return queryRunner;
}

describe('employee_notification category migrations on Postgres', () => {
	it('adds the column once inside its transaction, and drops it on down', async () => {
		const { ddl, queryRunner } = fakeRunner('postgres');
		const migration = new AddCategoryToEmployeeNotification1791000032300();
		inTransaction(queryRunner);

		await migration.up(queryRunner);
		await migration.up(queryRunner);
		await migration.down(queryRunner);

		expect(ddl).toEqual([
			'ALTER TABLE "employee_notification" ADD COLUMN "category" character varying(64)',
			'ALTER TABLE "employee_notification" DROP COLUMN "category"'
		]);
	});

	it('builds the index CONCURRENTLY when it is missing, and drops it CONCURRENTLY on down', async () => {
		const { ddl, queryRunner } = fakeRunner('postgres');
		const migration = new AddEmployeeNotificationCategoryIndex1791000032310();

		await migration.up(queryRunner);
		await migration.down(queryRunner);

		expect(ddl).toEqual([POSTGRES_CREATE, `DROP INDEX CONCURRENTLY IF EXISTS "${INDEX}"`]);
	});

	it('leaves a valid index alone', async () => {
		const { ddl, queryRunner } = fakeRunner('postgres', { pgIndex: [{ valid: true }] });

		await new AddEmployeeNotificationCategoryIndex1791000032310().up(queryRunner);

		expect(ddl).toEqual([]);
	});

	it('drops and rebuilds an index an interrupted concurrent build left invalid', async () => {
		const { ddl, queryRunner } = fakeRunner('postgres', { pgIndex: [{ valid: false }] });

		await new AddEmployeeNotificationCategoryIndex1791000032310().up(queryRunner);

		expect(ddl).toEqual([`DROP INDEX CONCURRENTLY IF EXISTS "${INDEX}"`, POSTGRES_CREATE]);
	});

	it('leaves CONCURRENTLY out inside a transaction block, as a rollback runs it', async () => {
		const { ddl, queryRunner } = fakeRunner('postgres');
		const migration = new AddEmployeeNotificationCategoryIndex1791000032310();

		await migration.up(inTransaction(queryRunner));
		await migration.down(queryRunner);

		expect(ddl).toEqual([
			`CREATE INDEX IF NOT EXISTS "${INDEX}" ON "employee_notification" ("tenantId", "receiverEmployeeId", "category", "isRead")`,
			`DROP INDEX IF EXISTS "${INDEX}"`
		]);
	});

	it('refuses a database they were not written for before running anything', async () => {
		for (const migration of migrations()) {
			const query = jest.fn();
			const hasTable = jest.fn();
			const queryRunner = {
				connection: { options: { type: 'mssql' } },
				hasTable,
				query
			} as unknown as QueryRunner;

			await expect(migration.up(queryRunner)).rejects.toThrow('Unsupported database');
			expect(hasTable).not.toHaveBeenCalled();
			expect(query).not.toHaveBeenCalled();
		}
	});
});

describe('employee_notification category migrations on MySQL', () => {
	it('adds what a first run left out with plain statements, and drops the index and the column on down', async () => {
		const { ddl, queryRunner } = fakeRunner('mysql', { columns: ['category'] });
		const [column, index] = migrations();

		await column.up(queryRunner);
		await index.up(queryRunner);
		await index.down(queryRunner);
		await column.down(queryRunner);

		expect(ddl).toEqual([
			`CREATE INDEX \`${INDEX}\` ON \`employee_notification\` (\`tenantId\`, \`receiverEmployeeId\`, \`category\`, \`isRead\`)`,
			`DROP INDEX \`${INDEX}\` ON \`employee_notification\``,
			'ALTER TABLE `employee_notification` DROP COLUMN `category`'
		]);
	});

	it('issues no statement when the column and the index exist', async () => {
		const { ddl, queryRunner } = fakeRunner('mysql', { columns: ['category'], indexes: [INDEX] });

		for (const migration of migrations()) {
			await migration.up(queryRunner);
		}

		expect(ddl).toEqual([]);
	});
});
