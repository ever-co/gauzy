// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BaseEntityEnum } from '@gauzy/contracts';
import { DataSource, QueryRunner, Table } from 'typeorm';
import { coreEntities } from '../core/entities';
import { Comment, TaskStatus } from '../core/entities/internal';
import { AddHelpdeskTaskColumns1791000050900 } from './migrations/1791000050900-AddHelpdeskTaskColumns';

/**
 * `1791000050900-AddHelpdeskTaskColumns` run for real on SQLite, and against recording PostgreSQL and MySQL runners for
 * the statements each of them gets. Every status and comment there is keeps its values and reads as it did: neither
 * waiting, nor closed, nor pinned.
 */
const TIMEOUT = 5 * 60 * 1000;

const STATUS = '50900000-0000-4000-8000-000000000001';
const COMMENT = '50900000-0000-4000-8000-000000000002';

const ADDED_COLUMNS: ReadonlyArray<[table: string, column: string]> = [
	['task_status', 'isWaiting'],
	['task_status', 'isClosed'],
	['task_status', 'customerLabels'],
	['comment', 'isPinned'],
	['comment', 'pinnedAt']
];

type ColumnInfo = { name: string; notnull: number; dflt_value: string | null; type: string };

/** What a DDL statement starts with. */
const DDL = /^\s*(CREATE|ALTER|DROP)\b/i;

const temporaryDatabase = (name: string) =>
	path.join(os.tmpdir(), `gauzy-${name}-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);

/** Runs one direction of the migration and answers the statements it sent. */
const run = async (dataSource: DataSource, direction: 'up' | 'down'): Promise<string[]> => {
	const queryRunner = dataSource.createQueryRunner();
	// SQLite has one runner per data source, which the repositories use too: the spy is taken off again
	const query = jest.spyOn(queryRunner, 'query');
	try {
		await new AddHelpdeskTaskColumns1791000050900()[direction](queryRunner);
		return query.mock.calls.map(([sql]) => sql);
	} finally {
		query.mockRestore();
		await queryRunner.release();
	}
};

const columnOf = async (dataSource: DataSource, table: string, name: string) => {
	const columns = (await dataSource.query(`PRAGMA table_info("${table}")`)) as ColumnInfo[];
	return columns.find((column) => column.name === name);
};

describe('helpdesk task columns migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = temporaryDatabase('helpdesk-task-columns');
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query(
			`CREATE TABLE "task_status" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar NOT NULL, "value" varchar NOT NULL, "isDone" boolean NOT NULL DEFAULT (0))`
		);
		await dataSource.query(
			`CREATE TABLE "comment" ("id" varchar PRIMARY KEY NOT NULL, "comment" text NOT NULL, "resolved" boolean)`
		);
		await dataSource.query(
			`INSERT INTO "task_status" ("id", "name", "value", "isDone") VALUES (?, 'Done', 'done', 1)`,
			[STATUS]
		);
		await dataSource.query(`INSERT INTO "comment" ("id", "comment", "resolved") VALUES (?, 'Ship it', 1)`, [
			COMMENT
		]);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	const rows = async () => ({
		statuses: await dataSource.query(`SELECT * FROM "task_status"`),
		comments: await dataSource.query(`SELECT * FROM "comment"`)
	});

	it('leaves every status and comment as it was: not waiting, not closed, not pinned', async () => {
		await run(dataSource, 'up');

		expect(await rows()).toEqual({
			statuses: [
				{
					id: STATUS,
					name: 'Done',
					value: 'done',
					isDone: 1,
					isWaiting: 0,
					isClosed: 0,
					customerLabels: null
				}
			],
			comments: [{ id: COMMENT, comment: 'Ship it', resolved: 1, isPinned: 0, pinnedAt: null }]
		});
	});

	it('sends no DDL when run twice, and keeps what was written in between', async () => {
		const first = await run(dataSource, 'up');
		await dataSource.query(`UPDATE "task_status" SET "isClosed" = 1, "customerLabels" = '{"en":"Solved"}'`);
		await dataSource.query(`UPDATE "comment" SET "isPinned" = 1, "pinnedAt" = '2026-12-28 09:00:00'`);
		const between = await rows();

		const second = await run(dataSource, 'up');

		expect(first.filter((sql) => DDL.test(sql))).toHaveLength(ADDED_COLUMNS.length);
		expect(second.filter((sql) => DDL.test(sql))).toEqual([]);
		expect(await rows()).toEqual(between);
		expect(between.statuses[0]).toMatchObject({ isClosed: 1, customerLabels: '{"en":"Solved"}' });
	});

	it('completes a run that stopped after its first column', async () => {
		await dataSource.query(`ALTER TABLE "task_status" ADD COLUMN "isWaiting" boolean NOT NULL DEFAULT (0)`);

		const statements = await run(dataSource, 'up');

		expect(statements.filter((sql) => DDL.test(sql))).toHaveLength(ADDED_COLUMNS.length - 1);
		for (const [table, name] of ADDED_COLUMNS) {
			expect(await columnOf(dataSource, table, name)).toBeDefined();
		}
	});

	it('drops only its columns, keeps the rows, and adds the columns again', async () => {
		const before = await rows();
		await run(dataSource, 'up');

		await run(dataSource, 'down');
		expect(await rows()).toEqual(before);

		await run(dataSource, 'down');
		expect(await rows()).toEqual(before);

		await run(dataSource, 'up');
		expect(await columnOf(dataSource, 'comment', 'pinnedAt')).toBeDefined();
	});

	it('leaves a database without the tables alone', async () => {
		await dataSource.query(`DROP TABLE "task_status"`);
		await dataSource.query(`DROP TABLE "comment"`);

		await run(dataSource, 'up');
		await run(dataSource, 'down');

		expect(await dataSource.query(`SELECT name FROM sqlite_master WHERE type = 'table'`)).toEqual([]);
	});
});

describe('the task status and comment entities on the migrated tables', () => {
	let dataSource: DataSource;
	let dbPath: string;
	/** The added columns as the entities would create them. */
	const mapped = new Map<string, Omit<ColumnInfo, 'name'>>();

	const definitionOf = async (table: string, name: string) => {
		const column = await columnOf(dataSource, table, name);
		return column && { type: column.type, notnull: column.notnull, dflt_value: column.dflt_value };
	};

	beforeAll(async () => {
		dbPath = temporaryDatabase('helpdesk-task-columns-map');
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Rows are written without the organizations, projects and users they would belong to
		await dataSource.query('PRAGMA foreign_keys = OFF');

		// The tables as the entities map them, then without the new columns: the state before the migration
		const queryRunner = dataSource.createQueryRunner();
		try {
			for (const entity of [TaskStatus, Comment]) {
				await queryRunner.createTable(Table.create(dataSource.getMetadata(entity), dataSource.driver), true);
			}
		} finally {
			await queryRunner.release();
		}
		for (const [table, name] of ADDED_COLUMNS) {
			mapped.set(name, await definitionOf(table, name));
			await dataSource.query(`ALTER TABLE "${table}" DROP COLUMN "${name}"`);
		}

		await run(dataSource, 'up');
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it.each(ADDED_COLUMNS)('creates %s.%s as the entity maps it', async (table, name) => {
		expect(mapped.get(name)).toBeDefined();
		expect(await definitionOf(table, name)).toEqual(mapped.get(name));
	});

	it('stores a status that says nothing of the new columns with their defaults', async () => {
		const repository = dataSource.getRepository(TaskStatus);
		const { id } = await repository.save(new TaskStatus({ name: 'Open', value: 'open', isTodo: true }));

		const stored = await repository.findOneByOrFail({ id });

		expect(stored).toMatchObject({ isTodo: true, isWaiting: false, isClosed: false, customerLabels: null });
	});

	it('reads the customer labels of a status back as they were written', async () => {
		const repository = dataSource.getRepository(TaskStatus);
		const customerLabels = { en: 'Waiting for you', 'en-GB': 'Over to you, “please”' };
		const { id } = await repository.save(
			new TaskStatus({ name: 'Awaiting customer', value: 'awaiting-customer', isWaiting: true, customerLabels })
		);

		const stored = await repository.findOneByOrFail({ id });

		expect(stored).toMatchObject({ isWaiting: true, isClosed: false, customerLabels });
	});

	it('stores a comment unpinned, and the time of a pin', async () => {
		const repository = dataSource.getRepository(Comment);
		const { id } = await repository.save(
			new Comment({ comment: 'Call back at noon', entity: BaseEntityEnum.Task, entityId: STATUS })
		);
		expect(await repository.findOneByOrFail({ id })).toMatchObject({ isPinned: false, pinnedAt: null });

		const pinnedAt = new Date('2026-12-28T09:00:00.000Z');
		await repository.update(id, { isPinned: true, pinnedAt });

		expect(await repository.findOneByOrFail({ id })).toMatchObject({ isPinned: true, pinnedAt });
	});
});

describe('helpdesk task columns migration on PostgreSQL and MySQL, by its statements', () => {
	/** A runner that records each statement; `present` answers every column probe "there". */
	const recording = (type: 'postgres' | 'mysql', present: boolean) => {
		const queries: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			isTransactionActive: true,
			hasTable: async () => true,
			hasColumn: async () => present,
			query: async (sql: string) => {
				queries.push(sql);
				return present ? [{ present: 1 }] : [];
			}
		} as unknown as QueryRunner;
		return { queries, queryRunner };
	};

	const alterationsOf = (queries: string[]) => queries.filter((sql) => DDL.test(sql));

	it('takes the core lock and adds the columns on PostgreSQL', async () => {
		const { queries, queryRunner } = recording('postgres', false);

		await new AddHelpdeskTaskColumns1791000050900().up(queryRunner);

		expect(queries).toContain('SELECT pg_advisory_xact_lock(hashtext($1))');
		expect(alterationsOf(queries)).toEqual([
			'ALTER TABLE "task_status" ADD COLUMN "isWaiting" boolean NOT NULL DEFAULT false',
			'ALTER TABLE "task_status" ADD COLUMN "isClosed" boolean NOT NULL DEFAULT false',
			'ALTER TABLE "task_status" ADD COLUMN "customerLabels" text',
			'ALTER TABLE "comment" ADD COLUMN "isPinned" boolean NOT NULL DEFAULT false',
			'ALTER TABLE "comment" ADD COLUMN "pinnedAt" TIMESTAMP'
		]);
	});

	it('adds the columns on MySQL', async () => {
		const { queries, queryRunner } = recording('mysql', false);

		await new AddHelpdeskTaskColumns1791000050900().up(queryRunner);

		expect(alterationsOf(queries)).toEqual([
			'ALTER TABLE `task_status` ADD COLUMN `isWaiting` tinyint NOT NULL DEFAULT 0',
			'ALTER TABLE `task_status` ADD COLUMN `isClosed` tinyint NOT NULL DEFAULT 0',
			'ALTER TABLE `task_status` ADD COLUMN `customerLabels` text NULL',
			'ALTER TABLE `comment` ADD COLUMN `isPinned` tinyint NOT NULL DEFAULT 0',
			'ALTER TABLE `comment` ADD COLUMN `pinnedAt` datetime NULL'
		]);
	});

	it.each([
		['postgres', (name: string) => `"${name}"`],
		['mysql', (name: string) => `\`${name}\``]
	] as const)('adds nothing to a migrated %s database, and drops the columns in reverse', async (type, quote) => {
		const { queries, queryRunner } = recording(type, true);

		await new AddHelpdeskTaskColumns1791000050900().up(queryRunner);
		expect(alterationsOf(queries)).toEqual([]);

		await new AddHelpdeskTaskColumns1791000050900().down(queryRunner);
		expect(alterationsOf(queries)).toEqual(
			[...ADDED_COLUMNS]
				.reverse()
				.map(([table, column]) => `ALTER TABLE ${quote(table)} DROP COLUMN ${quote(column)}`)
		);
	});
});
