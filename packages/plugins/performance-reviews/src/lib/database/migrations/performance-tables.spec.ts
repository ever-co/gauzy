/**
 * The tables of the performance setup and the side tables of goals and key results, created on a real SQLite file
 * database: their columns, indexes, unique rules and foreign keys; a second run changes nothing and `down` drops them.
 * PostgreSQL and MySQL have no server here: a runner that records each statement shows what they are sent.
 */
// The core barrel boots the whole application graph; the migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, QueryRunner } from 'typeorm';
import {
	ACME,
	countRows,
	createPlatformTables,
	EMPTY_TEMPLATE_LISTS,
	insertRow,
	runTableMigrations
} from '../../testing/performance-database';
import { IPerformanceTableSpec, tableIndexes } from '../performance-reviews-tables';
import {
	CreatePerformanceSetupTables1791000027100,
	PERFORMANCE_SETUP_TABLES
} from './1791000027100-CreatePerformanceSetupTables';
import {
	CreateGoalPerformanceTables1791000027110,
	GOAL_PERFORMANCE_TABLES
} from './1791000027110-CreateGoalPerformanceTables';

const TABLES: readonly IPerformanceTableSpec[] = [...PERFORMANCE_SETUP_TABLES, ...GOAL_PERFORMANCE_TABLES];

/** The references of each table besides tenant and organization, as `column -> table rule`. */
const REFERENCES: Record<string, string[]> = {
	focus_area: [],
	rating_criterion: ['skillId -> skill SET NULL'],
	rating_scale: [],
	review_template: ['scaleId -> rating_scale CASCADE'],
	review_template_position: [
		'employeeLevelId -> employee_level CASCADE',
		'organizationPositionId -> organization_position CASCADE',
		'templateId -> review_template CASCADE'
	],
	goal_performance: ['focusAreaId -> focus_area SET NULL', 'goalId -> goal CASCADE'],
	key_result_rollup: ['keyResultId -> key_result CASCADE'],
	key_result_metric: ['keyResultId -> key_result CASCADE', 'kpiId -> goal_kpi CASCADE']
};

const TABLE_NAMES = Object.keys(REFERENCES);
const UNIQUE_CONSTRAINT = /UNIQUE constraint failed/;
const EMPTY_SCALE = { points: '[]', bands: '[]' };

function schemaChanges(statements: readonly string[]): string[] {
	return statements.filter((sql) => /^\s*(CREATE|ALTER|DROP)\b/i.test(sql));
}

/** A runner for a dialect without a server here: every probe finds nothing, so it receives every statement. */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

/** The `CREATE TABLE` of a table among the recorded statements. */
function createStatementOf(statements: readonly string[], table: string): string {
	const pattern = new RegExp(`^CREATE TABLE IF NOT EXISTS ["\`]${table}["\`] `);
	return statements.find((sql) => pattern.test(sql)) ?? '';
}

describe('The performance tables', () => {
	it('come in the order their foreign keys need', () => {
		expect(TABLES.map((table) => table.name)).toEqual(TABLE_NAMES);
	});

	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;

		const tables = async (): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" NOT LIKE 'sqlite_%'`
			);
			return rows.map((row) => row.name).sort();
		};
		const columnsOf = async (table: string) => {
			const rows: Array<{ name: string; notnull: number }> = await dataSource.query(
				`PRAGMA table_info("${table}")`
			);
			return Object.fromEntries(rows.map((row) => [row.name, row.notnull === 0]));
		};
		const indexesOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = ? AND "sql" IS NOT NULL`,
				[table]
			);
			return rows.map((row) => row.name).sort();
		};
		const referencesOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ from: string; table: string; on_delete: string }> = await dataSource.query(
				`PRAGMA foreign_key_list("${table}")`
			);
			return rows.map((row) => `${row.from} -> ${row.table} ${row.on_delete}`).sort();
		};
		const softDelete = (table: string, id: string) =>
			dataSource.query(`UPDATE "${table}" SET "deletedAt" = datetime('now') WHERE "id" = ?`, [id]);

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'performance-tables-'));
		});

		afterAll(() => rmSync(directory, { recursive: true, force: true }));

		beforeEach(async () => {
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: join(directory, `${randomUUID()}.sqlite3`),
				logging: false
			});
			await dataSource.initialize();
			await createPlatformTables(dataSource);
			await runTableMigrations(dataSource);
		});

		afterEach(async () => {
			await dataSource.destroy();
		});

		it('have their columns, indexes and foreign keys', async () => {
			for (const table of TABLES) {
				const columns = Object.fromEntries(
					table.columns.map((column) => [column.name, column.nullable === true])
				);
				expect(await columnsOf(table.name)).toEqual(expect.objectContaining(columns));
				const indexNames = tableIndexes('sqlite', table).map((index) => index.name);
				expect(await indexesOf(table.name)).toEqual([...indexNames].sort());
				const base = ['organizationId -> organization CASCADE', 'tenantId -> tenant CASCADE'];
				expect({ table: table.name, references: await referencesOf(table.name) }).toEqual({
					table: table.name,
					references: [...REFERENCES[table.name], ...base].sort()
				});
			}
		});

		it('do not change when the migrations run again', async () => {
			expect(schemaChanges(await runTableMigrations(dataSource))).toEqual([]);
		});

		it('are dropped, and no other table with them, on the way down, and created again', async () => {
			const before = await tables();
			await runTableMigrations(dataSource, 'down');

			expect(await tables()).toEqual(before.filter((table) => !TABLE_NAMES.includes(table)));

			await runTableMigrations(dataSource);
			expect(await tables()).toEqual(before);
		});

		it('leave the goals, key results and indicators that exist as they are, without a side row', async () => {
			const [goal] = await dataSource.query(`SELECT * FROM "goal"`);
			const [keyResult] = await dataSource.query(`SELECT * FROM "key_result"`);

			expect(goal).toEqual({ id: ACME.goalId, name: 'Grow the business', progress: 40 });
			expect(keyResult).toEqual({ id: ACME.keyResultId, goalId: ACME.goalId, progress: 40 });
			for (const table of GOAL_PERFORMANCE_TABLES) {
				expect({ table: table.name, rows: await countRows(dataSource, table.name) }).toEqual({
					table: table.name,
					rows: 0
				});
			}
		});

		it.each([
			['focus_area', {}],
			['rating_criterion', { kind: 'GENERAL' }]
		])('hold one live %s of a name in an organization', async (table, values) => {
			const first = await insertRow(dataSource, table, { ...values, name: 'Quality' });

			await expect(insertRow(dataSource, table, { ...values, name: 'Quality' })).rejects.toThrow(
				UNIQUE_CONSTRAINT
			);
			await insertRow(dataSource, table, {
				...values,
				name: 'Quality',
				organizationId: ACME.sisterOrganizationId
			});
			await softDelete(table, first);
			await insertRow(dataSource, table, { ...values, name: 'Quality' });
			expect(await countRows(dataSource, table)).toBe(3);
		});

		it('hold one live default scale of an organization, and any number of other scales', async () => {
			const first = await insertRow(dataSource, 'rating_scale', { ...EMPTY_SCALE, name: 'Five', isDefault: 1 });
			await insertRow(dataSource, 'rating_scale', { ...EMPTY_SCALE, name: 'Four' });
			await insertRow(dataSource, 'rating_scale', { ...EMPTY_SCALE, name: 'Three' });

			await expect(
				insertRow(dataSource, 'rating_scale', { ...EMPTY_SCALE, name: 'Ten', isDefault: 1 })
			).rejects.toThrow(UNIQUE_CONSTRAINT);
			await insertRow(dataSource, 'rating_scale', {
				...EMPTY_SCALE,
				name: 'Five',
				isDefault: 1,
				organizationId: ACME.sisterOrganizationId
			});
			await softDelete('rating_scale', first);
			await insertRow(dataSource, 'rating_scale', { ...EMPTY_SCALE, name: 'Ten', isDefault: 1 });
			expect(await countRows(dataSource, 'rating_scale')).toBe(5);
		});

		it('give a position one template for a level, and one for every other level', async () => {
			const scaleId = await insertRow(dataSource, 'rating_scale', { ...EMPTY_SCALE, name: 'Five' });
			const template = { ...EMPTY_TEMPLATE_LISTS, scaleId };
			const templateId = await insertRow(dataSource, 'review_template', { ...template, name: 'Sales' });
			const match = { templateId, organizationPositionId: ACME.positionId };
			const everyLevel = `${ACME.positionId}:*`;
			await insertRow(dataSource, 'review_template_position', { ...match, matchKey: everyLevel });
			await insertRow(dataSource, 'review_template_position', {
				...match,
				employeeLevelId: ACME.levelId,
				matchKey: `${ACME.positionId}:${ACME.levelId}`
			});

			await expect(
				insertRow(dataSource, 'review_template_position', { ...match, matchKey: everyLevel })
			).rejects.toThrow(UNIQUE_CONSTRAINT);

			await dataSource.query(`DELETE FROM "organization_position" WHERE "id" = ?`, [ACME.positionId]);
			expect(await countRows(dataSource, 'review_template_position')).toBe(0);
			expect(await countRows(dataSource, 'review_template')).toBe(1);
		});

		it('keep a competency without its skill when the skill is deleted', async () => {
			await insertRow(dataSource, 'rating_criterion', { name: 'SQL', kind: 'COMPETENCY', skillId: ACME.skillId });

			await dataSource.query(`DELETE FROM "skill" WHERE "id" = ?`, [ACME.skillId]);

			expect(await dataSource.query(`SELECT "name", "skillId" FROM "rating_criterion"`)).toEqual([
				{ name: 'SQL', skillId: null }
			]);
		});

		it('hold one side row of a goal, a key result and an indicator', async () => {
			const rollup = { keyResultId: ACME.keyResultId, mode: 'AVERAGE' };
			const forKeyResult = { keyResultId: ACME.keyResultId, metric: 'HOURS' };
			const forIndicator = { kpiId: ACME.kpiId, metric: 'HOURS' };
			await insertRow(dataSource, 'goal_performance', { goalId: ACME.goalId });
			await insertRow(dataSource, 'key_result_rollup', rollup);
			await insertRow(dataSource, 'key_result_metric', forKeyResult);
			await insertRow(dataSource, 'key_result_metric', forIndicator);

			for (const [table, values] of [
				['goal_performance', { goalId: ACME.goalId }],
				['key_result_rollup', rollup],
				['key_result_metric', forKeyResult],
				['key_result_metric', forIndicator]
			] as Array<[string, Record<string, unknown>]>) {
				await expect(insertRow(dataSource, table, values)).rejects.toThrow(UNIQUE_CONSTRAINT);
			}
			const [goalRow] = await dataSource.query(`SELECT "state", "inAlignmentCycle" FROM "goal_performance"`);
			expect(goalRow).toEqual({ state: 'NOT_STARTED', inAlignmentCycle: 0 });
		});

		it('lose the side rows of a goal, a key result and an indicator with it', async () => {
			await insertRow(dataSource, 'goal_performance', { goalId: ACME.goalId });
			await insertRow(dataSource, 'key_result_rollup', { keyResultId: ACME.keyResultId, mode: 'AVERAGE' });
			await insertRow(dataSource, 'key_result_metric', { keyResultId: ACME.keyResultId, metric: 'HOURS' });
			await insertRow(dataSource, 'key_result_metric', { kpiId: ACME.kpiId, metric: 'HOURS' });

			await dataSource.query(`DELETE FROM "goal_kpi" WHERE "id" = ?`, [ACME.kpiId]);
			expect(await countRows(dataSource, 'key_result_metric')).toBe(1);

			// The key result goes with its goal, and its side rows with it.
			await dataSource.query(`DELETE FROM "goal" WHERE "id" = ?`, [ACME.goalId]);
			for (const { name } of GOAL_PERFORMANCE_TABLES) {
				expect({ name, rows: await countRows(dataSource, name) }).toEqual({ name, rows: 0 });
			}
		});

		it('keep a goal in no focus area when its focus area is deleted', async () => {
			const focusAreaId = await insertRow(dataSource, 'focus_area', { name: 'Delivery' });
			await insertRow(dataSource, 'goal_performance', { goalId: ACME.goalId, focusAreaId });

			await dataSource.query(`DELETE FROM "focus_area" WHERE "id" = ?`, [focusAreaId]);

			expect(await dataSource.query(`SELECT "goalId", "focusAreaId" FROM "goal_performance"`)).toEqual([
				{ goalId: ACME.goalId, focusAreaId: null }
			]);
		});
	});

	describe('on PostgreSQL and MySQL (statements recorded)', () => {
		const record = async (type: 'postgres' | 'mysql', direction: 'up' | 'down' = 'up') => {
			const { queryRunner, statements } = recordingRunner(type);
			const steps = [
				new CreatePerformanceSetupTables1791000027100(),
				new CreateGoalPerformanceTables1791000027110()
			];
			for (const migration of direction === 'up' ? steps : steps.reverse()) {
				await migration[direction](queryRunner);
			}
			return statements;
		};

		it('are created on PostgreSQL after the advisory lock of the set, with their indexes and keys', async () => {
			const statements = await record('postgres');

			expect(statements[0]).toBe('SELECT pg_advisory_xact_lock(hashtext($1))');
			for (const table of TABLES) {
				const create = createStatementOf(statements, table.name);
				for (const column of table.columns) {
					expect(create).toContain(`"${column.name}" ${column.type.postgres}`);
				}
				expect(create).toContain('PRIMARY KEY ("id")');
			}
			expect(createStatementOf(statements, 'rating_scale')).toContain('"bands" jsonb NOT NULL');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_rating_scale_default" ON "rating_scale" ("organizationId") WHERE "isDefault" = true AND "deletedAt" IS NULL'
			);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX "UQ_key_result_metric_kpi" ON "key_result_metric" ("kpiId") WHERE "deletedAt" IS NULL AND "kpiId" IS NOT NULL'
			);
			expect(statements).toContain(
				'ALTER TABLE "goal_performance" ADD CONSTRAINT "FK_goal_performance_goal" FOREIGN KEY ("goalId") REFERENCES "goal"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
			);
		});

		it('keep the live rules on MySQL through generated keys', async () => {
			const statements = await record('mysql');

			for (const table of TABLES) {
				const create = createStatementOf(statements, table.name);
				expect({
					table: table.name,
					deletedKey: create.includes('`deletedKey` varchar(36) GENERATED')
				}).toEqual({
					table: table.name,
					deletedKey: table.name !== 'rating_scale'
				});
			}
			expect(createStatementOf(statements, 'rating_scale')).toContain('`isDefaultKey` tinyint GENERATED');
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_rating_scale_default` ON `rating_scale` (`organizationId`, `isDefaultKey`)'
			);
			expect(statements).toContain(
				'CREATE UNIQUE INDEX `UQ_focus_area_org_name` ON `focus_area` (`organizationId`, `name`, `deletedKey`)'
			);
		});

		/** Bytes a column takes in a MySQL index key: four per `utf8mb4` character. */
		function mysqlKeyBytes(table: IPerformanceTableSpec, column: string): number {
			const declared = table.columns.find((entry) => entry.name === column)?.type.mysql ?? 'varchar(36)';
			const length = /^varchar\((\d+)\)$/.exec(declared);
			return length ? Number(length[1]) * 4 : 8;
		}

		it('keep every MySQL index key within its 3072 bytes, and every name within 63 characters', () => {
			for (const table of TABLES) {
				const indexes = tableIndexes('mysql', table);
				for (const index of indexes) {
					const bytes = index.columns.reduce((sum, column) => sum + mysqlKeyBytes(table, column), 0);
					expect({ index: index.name, fits: bytes <= 3072 }).toEqual({ index: index.name, fits: true });
				}
				const names = [...indexes, ...(table.foreignKeys ?? [])].map(({ name }) => name);
				expect(names.filter((name) => name.length > 63)).toEqual([]);
			}
		});

		it.each(['postgres', 'mysql'] as const)('are dropped before the ones they reference on %s', async (type) => {
			const dropped = (await record(type, 'down')).filter((sql) => sql.startsWith('DROP TABLE'));

			expect(dropped.map((sql) => sql.replace(/^DROP TABLE IF EXISTS ["`]|["`]$/g, ''))).toEqual(
				[...TABLE_NAMES].reverse()
			);
		});
	});
});
