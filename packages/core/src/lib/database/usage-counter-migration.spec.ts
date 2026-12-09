// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { coreEntities } from '../core/entities';
import { UsageCounter } from '../core/entities/internal';
import { CreateUsageCounter1791000029900 } from './migrations/1791000029900-CreateUsageCounter';

const TIMEOUT = 5 * 60 * 1000;

const TABLE = 'usage_counter';
const TENANT = '29900000-0000-4000-8000-00000000000a';
const ORGANIZATION = '29900000-0000-4000-8000-0000000000a1';

/** The columns the `UsageCounter` entity maps, base columns included. */
const ENTITY_COLUMNS = [
	'archivedAt',
	'createdAt',
	'createdByUserId',
	'deletedAt',
	'deletedByUserId',
	'firstAt',
	'grain',
	'id',
	'isActive',
	'isArchived',
	'lastAt',
	'metric',
	'organizationId',
	'organizationKey',
	'subjectId',
	'subjectKey',
	'subjectKind',
	'tenantId',
	'unit',
	'updatedAt',
	'updatedByUserId',
	'value',
	'windowStart'
];

/** What a DDL statement starts with. */
const DDL = /^\s*(CREATE|ALTER|DROP)\b/i;

/**
 * `1791000029900-CreateUsageCounter` run for real on SQLite (up, up again, down, up), against recording PostgreSQL
 * and MySQL runners for the statements each of them gets, and against the columns the entity maps.
 */
describe('usage_counter entity', () => {
	it(
		'maps the columns the migration creates',
		async () => {
			const dataSource = new DataSource({
				type: 'better-sqlite3',
				database: ':memory:',
				entities: coreEntities,
				synchronize: false,
				logging: false
			});
			await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();

			const metadata = dataSource.getMetadata(UsageCounter);
			const mapped = metadata.columns.map((column) => column.databaseName).sort();

			expect(metadata.tableName).toBe(TABLE);
			expect(mapped).toEqual(ENTITY_COLUMNS);
		},
		TIMEOUT
	);
});

describe('usage_counter migration on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-usage-counter-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = ON');
		for (const table of ['tenant', 'organization']) {
			await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
		}
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT]);
		await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [ORGANIZATION]);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	/** Runs one direction of the migration and answers the statements it sent. */
	const run = async (direction: 'up' | 'down'): Promise<string[]> => {
		const queryRunner = dataSource.createQueryRunner();
		const statements: string[] = [];
		const query = queryRunner.query.bind(queryRunner);
		queryRunner.query = (async (sql: string, parameters?: unknown[]) => {
			statements.push(sql);
			return query(sql, parameters);
		}) as QueryRunner['query'];
		try {
			await new CreateUsageCounter1791000029900()[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
		return statements;
	};

	const columns = async (): Promise<string[]> => {
		const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info(${TABLE})`);
		return rows.map((row) => row.name).sort();
	};

	const indexes = async (): Promise<Map<string, number>> => {
		const rows: Array<{ name: string; unique: number }> = await dataSource.query(`PRAGMA index_list(${TABLE})`);
		return new Map(rows.map((row) => [row.name, row.unique]));
	};

	/** Writes one counter row; `overrides` replaces any of its columns. */
	const insertCounter = (id: string, overrides: Record<string, unknown> = {}) => {
		const row: Record<string, unknown> = {
			id,
			tenantId: TENANT,
			organizationId: null,
			organizationKey: '*',
			subjectKind: 'TENANT',
			subjectId: null,
			subjectKey: '*',
			metric: 'ai.tokens',
			unit: 'TOKENS',
			grain: 'DAY',
			windowStart: '2026-11-29',
			value: 1,
			firstAt: '2026-11-29 09:00:00',
			lastAt: '2026-11-29 09:00:00',
			...overrides
		};
		const names = Object.keys(row);
		const quotedNames = names.map((name) => `"${name}"`).join(', ');
		const placeholders = names.map(() => '?').join(', ');
		return dataSource.query(
			`INSERT INTO "${TABLE}" (${quotedNames}) VALUES (${placeholders})`,
			names.map((name) => row[name])
		);
	};

	it('creates the table with the columns of the entity and its indexes', async () => {
		await run('up');

		expect(await columns()).toEqual(ENTITY_COLUMNS);
		const created = await indexes();
		expect(created.get('UQ_usage_counter_window')).toBe(1);
		expect(created.get('IDX_usage_counter_tenant_metric_window')).toBe(0);
		expect(created.get('IDX_usage_counter_tenant')).toBe(0);
		expect(created.get('IDX_usage_counter_organization')).toBe(0);
	});

	it('changes nothing when up runs a second time', async () => {
		const first = await run('up');
		await insertCounter('counter-1');

		const second = await run('up');

		expect(first.filter((sql) => DDL.test(sql)).length).toBeGreaterThan(0);
		expect(second.filter((sql) => DDL.test(sql))).toEqual([]);
		expect(await dataSource.query(`SELECT "id" FROM "${TABLE}"`)).toEqual([{ id: 'counter-1' }]);
	});

	it('keeps one row per counter and window when the organization and the subject are both empty', async () => {
		await run('up');
		await insertCounter('counter-1');

		await expect(insertCounter('counter-2')).rejects.toThrow(/UNIQUE/);
		await insertCounter('counter-3', { grain: 'MONTH', windowStart: '2026-11-01' });
		await insertCounter('counter-4', { organizationId: ORGANIZATION, organizationKey: ORGANIZATION });
		await insertCounter('counter-5', { subjectKind: 'AGENT', subjectId: 'agent-1', subjectKey: 'agent-1' });

		const rows = await dataSource.query(`SELECT "id" FROM "${TABLE}" ORDER BY "id"`);
		expect(rows.map((row: { id: string }) => row.id)).toEqual(['counter-1', 'counter-3', 'counter-4', 'counter-5']);
	});

	it('lets the counters go with their organization and their tenant', async () => {
		await run('up');
		await insertCounter('tenant-wide');
		await insertCounter('of-organization', { organizationId: ORGANIZATION, organizationKey: ORGANIZATION });

		await dataSource.query(`DELETE FROM "organization" WHERE "id" = ?`, [ORGANIZATION]);
		expect(await dataSource.query(`SELECT "id" FROM "${TABLE}"`)).toEqual([{ id: 'tenant-wide' }]);

		await dataSource.query(`DELETE FROM "tenant" WHERE "id" = ?`, [TENANT]);
		expect(await dataSource.query(`SELECT "id" FROM "${TABLE}"`)).toEqual([]);
	});

	it('drops the table on down, and creates it again on the next up', async () => {
		await run('up');

		await run('down');
		expect(await columns()).toEqual([]);

		await run('up');
		expect(await columns()).toEqual(ENTITY_COLUMNS);
	});
});

describe('usage_counter migration on PostgreSQL and MySQL', () => {
	/** A runner that records each statement; `present` answers every table, index and key probe "there". */
	const recordingRunner = (type: 'postgres' | 'mysql', present: boolean) => {
		const statements: string[] = [];
		const queryRunner = {
			connection: { options: { type } },
			isTransactionActive: true,
			hasTable: async () => present,
			query: async (sql: string) => {
				statements.push(sql.replace(/\s+/g, ' ').trim());
				if (sql.includes('GET_LOCK')) {
					return [{ acquired: 1 }];
				}
				if (present && sql.startsWith('SELECT 1')) {
					return [{ found: 1 }];
				}
				return [];
			}
		} as unknown as QueryRunner;
		return { statements, queryRunner };
	};

	it('creates the table, its unique counter index and the keys that cascade on PostgreSQL, under the lock', async () => {
		const { statements, queryRunner } = recordingRunner('postgres', false);

		await new CreateUsageCounter1791000029900().up(queryRunner);

		expect(statements[0]).toContain('pg_advisory_xact_lock');
		const createTable = statements.find((sql) => sql.startsWith('CREATE TABLE'));
		expect(createTable).toContain('"usage_counter"');
		expect(createTable).toContain('"value" numeric(28,9) NOT NULL DEFAULT 0');
		expect(createTable).toContain('CONSTRAINT "PK_usage_counter" PRIMARY KEY ("id")');
		expect(statements).toContain(
			'CREATE UNIQUE INDEX "UQ_usage_counter_window" ON "usage_counter" ("tenantId", "organizationKey", "subjectKind", "subjectKey", "metric", "unit", "grain", "windowStart")'
		);
		const tenantKey = statements.find((sql) => sql.includes('FOREIGN KEY ("tenantId") REFERENCES "tenant"'));
		expect(tenantKey).toContain('ON DELETE CASCADE');
		const organizationKey = statements.find((sql) =>
			sql.includes('FOREIGN KEY ("organizationId") REFERENCES "organization"')
		);
		expect(organizationKey).toContain('ON DELETE CASCADE');
	});

	it('creates the MySQL table under a named lock MySQL accepts, which it releases', async () => {
		const { statements, queryRunner } = recordingRunner('mysql', false);

		await new CreateUsageCounter1791000029900().up(queryRunner);

		expect(statements[0]).toContain('GET_LOCK');
		const createTable = statements.find((sql) => sql.startsWith('CREATE TABLE'));
		expect(createTable).toContain('`value` decimal(28,9) NOT NULL DEFAULT 0');
		expect(createTable).toContain('ENGINE=InnoDB');
		expect(statements).toContain(
			'CREATE UNIQUE INDEX `UQ_usage_counter_window` ON `usage_counter` (`tenantId`, `organizationKey`, `subjectKind`, `subjectKey`, `metric`, `unit`, `grain`, `windowStart`)'
		);
		expect(statements.at(-1)).toContain('RELEASE_LOCK');
	});

	it.each(['postgres', 'mysql'] as const)(
		'sends no DDL on %s when the table, indexes and keys are there',
		async (type) => {
			const { statements, queryRunner } = recordingRunner(type, true);

			await new CreateUsageCounter1791000029900().up(queryRunner);

			expect(statements.filter((sql) => DDL.test(sql))).toEqual([]);
		}
	);

	it('drops the table on down', async () => {
		const postgres = recordingRunner('postgres', true);
		await new CreateUsageCounter1791000029900().down(postgres.queryRunner);
		expect(postgres.statements).toEqual(['DROP TABLE IF EXISTS "usage_counter"']);

		const mysql = recordingRunner('mysql', true);
		await new CreateUsageCounter1791000029900().down(mysql.queryRunner);
		expect(mysql.statements).toEqual(['DROP TABLE IF EXISTS `usage_counter`']);
	});
});
