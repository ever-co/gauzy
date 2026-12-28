/**
 * The project costing table migrations on a real SQLite database (up, up again, down, up again, the unique rules and
 * what a deletion takes with it), and spelled for PostgreSQL and MySQL through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migrations call nothing else in it.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
	...jest.requireActual('@gauzy/core/src/lib/database/core-table')
}));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import {
	CreateProjectBudgetTables1791000094140,
	CreateProjectCostingSetupTables1791000094100,
	CreateTimeCostingTables1791000094130
} from './migrations';
import { PROJECT_COSTING_MIGRATIONS, PROJECT_COSTING_TABLES } from './project-costing-migrations';
import { IProjectCostingTable } from './project-costing-tables';

type Migration = new () => MigrationInterface;

const TABLE_MIGRATIONS: readonly Migration[] = [
	CreateProjectCostingSetupTables1791000094100,
	CreateTimeCostingTables1791000094130,
	CreateProjectBudgetTables1791000094140
];

/** The columns of `TenantOrganizationBaseEntity`, which every table carries first. */
const BASE_COLUMNS = [
	'deletedAt',
	'createdAt',
	'updatedAt',
	'createdByUserId',
	'updatedByUserId',
	'deletedByUserId',
	'id',
	'isActive',
	'isArchived',
	'archivedAt',
	'tenantId',
	'organizationId'
];

/** The platform tables the foreign keys name, as stand-ins with the one column they reference. */
const PLATFORM_TABLES = [
	'employee',
	'employee_level',
	'expense_category',
	'organization',
	'organization_contact',
	'organization_department',
	'organization_project',
	'organization_project_module',
	'task',
	'task_template',
	'tenant',
	'time_log',
	'timesheet'
];

const LONGEST_POSTGRES_NAME = 63;

async function runUp(queryRunner: QueryRunner, migrations: readonly Migration[] = TABLE_MIGRATIONS): Promise<void> {
	for (const migration of migrations) {
		await new migration().up(queryRunner);
	}
}

async function runDown(queryRunner: QueryRunner): Promise<void> {
	for (const migration of [...TABLE_MIGRATIONS].reverse()) {
		await new migration().down(queryRunner);
	}
}

/** A PostgreSQL or MySQL runner that records each statement and answers every probe "not there yet". */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('the project costing migrations', () => {
	it('are registered in timestamp order, within the range kept for the plugin', () => {
		const timestamps = PROJECT_COSTING_MIGRATIONS.map((migration) => Number(new migration().name?.slice(-13)));

		expect(timestamps).toEqual([...timestamps].sort((left, right) => left - right));
		expect(new Set(timestamps).size).toBe(timestamps.length);
		timestamps.forEach((timestamp) => {
			expect(timestamp).toBeGreaterThanOrEqual(1791000094100);
			expect(timestamp).toBeLessThanOrEqual(1791000094199);
		});
	});

	it('create eleven tables, each once', () => {
		expect(PROJECT_COSTING_TABLES.map((table) => table.name)).toEqual([
			'project_type',
			'project_profile',
			'project_sales_order_link',
			'project_stakeholder',
			'work_activity_type',
			'rate_card',
			'time_log_cost',
			'timesheet_portion',
			'project_budget',
			'project_budget_version',
			'project_budget_line'
		]);
	});

	it('index every column a foreign key starts from, so that deleting the row it names reads no whole table', () => {
		const unindexed = PROJECT_COSTING_TABLES.flatMap((table) => {
			const firstColumns = [...(table.indexes ?? []), ...(table.liveUniques ?? [])].map(
				({ columns }) => columns[0]
			);
			return (table.foreignKeys ?? [])
				.filter(({ column }) => !firstColumns.includes(column))
				.map(({ column }) => `${table.name}.${column}`);
		});

		expect(unindexed).toEqual([]);
	});

	it('give every index and foreign key a name PostgreSQL keeps whole, used once', () => {
		const names = PROJECT_COSTING_TABLES.flatMap((table) => [
			...(table.indexes ?? []).map(({ name }) => name),
			...(table.liveUniques ?? []).map(({ name }) => name),
			...(table.foreignKeys ?? []).map(({ name }) => name)
		]);

		expect(names.filter((name) => name.length > LONGEST_POSTGRES_NAME)).toEqual([]);
		expect(new Set(names).size).toBe(names.length);
	});

	describe('on SQLite', () => {
		let directory: string;
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let ids: Record<string, string>;

		const columnsOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("${table}")`);
			return rows.map((row) => row.name);
		};
		const indexesOf = async (table: string): Promise<Record<string, string>> => {
			const rows: Array<{ name: string; sql: string }> = await dataSource.query(
				`SELECT "name", "sql" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = ? AND "sql" IS NOT NULL`,
				[table]
			);
			return Object.fromEntries(rows.map((row) => [row.name, row.sql]));
		};
		const foreignKeysOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ from: string; table: string; on_delete: string }> = await dataSource.query(
				`PRAGMA foreign_key_list("${table}")`
			);
			return rows.map((row) => `${row.from} -> ${row.table} ${row.on_delete}`).sort();
		};
		const tablesInDatabase = async (): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' ORDER BY "name"`
			);
			return rows.map((row) => row.name);
		};
		const schema = async (): Promise<Record<string, unknown>> => {
			const tables: Record<string, unknown> = {};
			for (const { name } of PROJECT_COSTING_TABLES) {
				tables[name] = [await columnsOf(name), await indexesOf(name), await foreignKeysOf(name)];
			}
			return tables;
		};
		/** Inserts one row of the organization the platform rows belong to, and answers its id. */
		const insert = async (table: string, values: Record<string, unknown>): Promise<string> => {
			const row: Record<string, unknown> = {
				id: randomUUID(),
				tenantId: ids['tenant'],
				organizationId: ids['organization'],
				...values
			};
			const columns = Object.keys(row);
			await dataSource.query(
				`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
				Object.values(row)
			);
			return String(row['id']);
		};
		const remove = (table: string, id: string) => dataSource.query(`DELETE FROM "${table}" WHERE "id" = ?`, [id]);
		const softDelete = (table: string, id: string) =>
			dataSource.query(`UPDATE "${table}" SET "deletedAt" = datetime('now') WHERE "id" = ?`, [id]);
		const rowsOf = (table: string, columns: string[]) =>
			dataSource.query(`SELECT ${columns.map((column) => `"${column}"`).join(', ')} FROM "${table}"`);

		beforeEach(async () => {
			directory = mkdtempSync(join(tmpdir(), 'gauzy-project-costing-'));
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: join(directory, 'test.sqlite3'),
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query('PRAGMA foreign_keys = ON');
			ids = {};
			for (const table of PLATFORM_TABLES) {
				ids[table] = randomUUID();
				await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
				await dataSource.query(`INSERT INTO "${table}" ("id") VALUES (?)`, [ids[table]]);
			}
			queryRunner = dataSource.createQueryRunner();
			await runUp(queryRunner);
		});

		afterEach(async () => {
			await queryRunner?.release();
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			rmSync(directory, { recursive: true, force: true });
		});

		it.each(PROJECT_COSTING_TABLES.map((table) => [table.name, table] as [string, IProjectCostingTable]))(
			'creates %s with the base columns, its own, its indexes and its foreign keys',
			async (name, table) => {
				expect(await columnsOf(name)).toEqual([...BASE_COLUMNS, ...table.columns.map((column) => column.name)]);

				const indexes = await indexesOf(name);
				expect(Object.keys(indexes).sort()).toEqual(
					[
						`IDX_${name}_tenant`,
						`IDX_${name}_organization`,
						`IDX_${name}_is_active`,
						`IDX_${name}_is_archived`,
						...(table.indexes ?? []).map((index) => index.name),
						...(table.liveUniques ?? []).map((unique) => unique.name)
					].sort()
				);
				(table.liveUniques ?? []).forEach((unique) => {
					expect(indexes[unique.name]).toContain('CREATE UNIQUE INDEX');
					expect(indexes[unique.name]).toContain('WHERE "deletedAt" IS NULL');
				});
				expect(await foreignKeysOf(name)).toEqual(
					[
						...(table.foreignKeys ?? []).map((key) => `${key.column} -> ${key.references} ${key.onDelete}`),
						'organizationId -> organization CASCADE',
						'tenantId -> tenant CASCADE'
					].sort()
				);
			}
		);

		it('changes nothing when it runs a second time, and keeps the rows', async () => {
			const before = await schema();
			await insert('project_type', { name: 'Retained work' });

			await runUp(queryRunner);

			expect(await schema()).toEqual(before);
			expect(await rowsOf('project_type', ['name'])).toEqual([{ name: 'Retained work' }]);
		});

		it('drops its own tables on the way down, and comes back up the same', async () => {
			const before = await schema();

			await runDown(queryRunner);
			expect(await tablesInDatabase()).toEqual(PLATFORM_TABLES);

			await runUp(queryRunner);
			expect(await schema()).toEqual(before);
		});

		describe('refuses a second live row, and takes one again after the first was deleted, for', () => {
			const live: [string, () => [string, Record<string, unknown>]][] = [
				['the name of a project type', () => ['project_type', { name: 'Implementation' }]],
				['the name of an activity type', () => ['work_activity_type', { name: 'Design' }]],
				[
					'a sales order of a project',
					() => [
						'project_sales_order_link',
						{ organizationProjectId: ids['organization_project'], salesOrderId: 'order-1' }
					]
				],
				[
					'a stakeholder of a project',
					() => [
						'project_stakeholder',
						{
							organizationProjectId: ids['organization_project'],
							organizationContactId: ids['organization_contact']
						}
					]
				],
				[
					'the scope and day of a rate card',
					() => [
						'rate_card',
						{ currency: 'EUR', effectiveFrom: '2026-01-01', scopeKey: 'employee:1', costRate: 40 }
					]
				],
				[
					'the budget of a project',
					() => ['project_budget', { organizationProjectId: ids['organization_project'] }]
				]
			];

			it.each(live)('%s', async (_what, rowOf) => {
				const [table, values] = rowOf();
				const first = await insert(table, values);

				await expect(insert(table, values)).rejects.toThrow(/UNIQUE/);

				await softDelete(table, first);
				await expect(insert(table, values)).resolves.toEqual(expect.any(String));
				await expect(insert(table, values)).rejects.toThrow(/UNIQUE/);
			});

			it('nothing another organization names the same', async () => {
				const other = randomUUID();
				await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [other]);
				await insert('project_type', { name: 'Implementation' });

				await expect(
					insert('project_type', { name: 'Implementation', organizationId: other })
				).resolves.toEqual(expect.any(String));
			});
		});

		it('keeps one profile per project and one cost per time log, deleted or not', async () => {
			const profile = { organizationProjectId: ids['organization_project'] };
			const cost = { timeLogId: ids['time_log'], logDate: '2026-02-03', costCurrency: 'EUR' };
			await softDelete('project_profile', await insert('project_profile', profile));
			await softDelete('time_log_cost', await insert('time_log_cost', cost));

			await expect(insert('project_profile', profile)).rejects.toThrow(/UNIQUE/);
			await expect(insert('time_log_cost', cost)).rejects.toThrow(/UNIQUE/);
		});

		it('keeps one portion per timesheet and project key, the time without a project included', async () => {
			const portion = { timesheetId: ids['timesheet'], projectKey: '-' };
			await insert('timesheet_portion', portion);

			await expect(insert('timesheet_portion', portion)).rejects.toThrow(/UNIQUE/);
			await expect(insert('timesheet_portion', { ...portion, projectKey: 'project-1' })).resolves.toBeDefined();
		});

		it('starts a row with the defaults that leave everything as it is', async () => {
			await insert('project_profile', { organizationProjectId: ids['organization_project'] });
			await insert('time_log_cost', { timeLogId: ids['time_log'], logDate: '2026-02-03', costCurrency: 'EUR' });
			await insert('timesheet_portion', { timesheetId: ids['timesheet'], projectKey: '-' });
			await insert('work_activity_type', { name: 'Design' });

			expect(
				await rowsOf('project_profile', [
					'contractSource',
					'progressMethod',
					'progress',
					'trackedSeconds',
					'version'
				])
			).toEqual([
				{ contractSource: 'TYPED', progressMethod: 'MANUAL', progress: 0, trackedSeconds: 0, version: 1 }
			]);
			expect(
				await rowsOf('time_log_cost', [
					'costSource',
					'costRate',
					'costRateToOrg',
					'costAmount',
					'approvalState'
				])
			).toEqual([{ costSource: 'NONE', costRate: 0, costRateToOrg: 1, costAmount: 0, approvalState: 'OPEN' }]);
			expect(await rowsOf('timesheet_portion', ['state', 'overrideBy'])).toEqual([
				{ state: 'PENDING', overrideBy: 'NONE' }
			]);
			expect(await rowsOf('work_activity_type', ['isBillable', 'isProductive', 'isDefault'])).toEqual([
				{ isBillable: 1, isProductive: 1, isDefault: 0 }
			]);
		});

		it('never holds up the deletion of a project, and takes what belongs to it', async () => {
			const project = { organizationProjectId: ids['organization_project'] };
			await insert('project_profile', project);
			await insert('project_sales_order_link', { ...project, salesOrderId: 'order-1' });
			await insert('project_stakeholder', { ...project, organizationContactId: ids['organization_contact'] });
			await insert('rate_card', {
				...project,
				currency: 'EUR',
				effectiveFrom: '2026-01-01',
				scopeKey: 'project:1'
			});
			await insert('time_log_cost', {
				...project,
				timeLogId: ids['time_log'],
				logDate: '2026-02-03',
				costCurrency: 'EUR'
			});
			await insert('timesheet_portion', { ...project, timesheetId: ids['timesheet'], projectKey: 'project-1' });
			const budgetId = await insert('project_budget', project);
			const versionId = await insert('project_budget_version', { budgetId, version: 1, currency: 'EUR' });
			await insert('project_budget_line', { versionId, lineKey: 'line-1', kind: 'LABOR' });

			await remove('organization_project', ids['organization_project']);

			for (const table of [
				'project_profile',
				'project_sales_order_link',
				'project_stakeholder',
				'rate_card',
				'project_budget',
				'project_budget_version',
				'project_budget_line'
			]) {
				expect({ table, rows: await rowsOf(table, ['id']) }).toEqual({ table, rows: [] });
			}
			// The time was worked, and the timesheet was submitted: both stay, without the project.
			expect(await rowsOf('time_log_cost', ['timeLogId', 'organizationProjectId'])).toEqual([
				{ timeLogId: ids['time_log'], organizationProjectId: null }
			]);
			expect(await rowsOf('timesheet_portion', ['projectKey', 'organizationProjectId'])).toEqual([
				{ projectKey: 'project-1', organizationProjectId: null }
			]);
		});

		it('never holds up the deletion of a time log or a timesheet', async () => {
			await insert('time_log_cost', {
				timeLogId: ids['time_log'],
				timesheetId: ids['timesheet'],
				logDate: '2026-02-03',
				costCurrency: 'EUR'
			});
			await insert('timesheet_portion', { timesheetId: ids['timesheet'], projectKey: '-' });

			await remove('timesheet', ids['timesheet']);
			expect(await rowsOf('timesheet_portion', ['id'])).toEqual([]);
			expect(await rowsOf('time_log_cost', ['timesheetId'])).toEqual([{ timesheetId: null }]);

			await remove('time_log', ids['time_log']);
			expect(await rowsOf('time_log_cost', ['id'])).toEqual([]);
		});

		it('deletes a rate card with the person it is for, rather than making it a rate for everyone', async () => {
			const card = { currency: 'EUR', effectiveFrom: '2026-01-01' };
			await insert('rate_card', { ...card, scopeKey: 'employee:1', employeeId: ids['employee'] });
			await insert('rate_card', { ...card, scopeKey: 'everyone' });

			await remove('employee', ids['employee']);

			expect(await rowsOf('rate_card', ['scopeKey'])).toEqual([{ scopeKey: 'everyone' }]);
		});
	});

	describe.each(['postgres', 'mysql'] as const)('on %s', (type) => {
		const quote = (name: string) => ({ postgres: `"${name}"`, mysql: `\`${name}\`` })[type];
		let statements: string[];

		beforeEach(async () => {
			const recorder = recordingRunner(type);
			await runUp(recorder.queryRunner);
			statements = recorder.statements;
		});

		it('creates each table with every column in the type and default of the dialect', () => {
			const creations = statements.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'));

			expect(creations).toHaveLength(PROJECT_COSTING_TABLES.length);
			PROJECT_COSTING_TABLES.forEach((table, position) => {
				const creation = creations[position];
				expect(creation.startsWith(`CREATE TABLE IF NOT EXISTS ${quote(table.name)} (`)).toBe(true);
				table.columns.forEach((column) => {
					const nullability = column.nullable ? '' : ' NOT NULL';
					expect(creation).toContain(`${quote(column.name)} ${column.type[type]}${nullability}`);
				});
			});
		});

		it('adds each index and each foreign key once', () => {
			const indexes = statements.filter((sql) => /^CREATE (UNIQUE )?INDEX/.test(sql));
			const foreignKeys = statements.filter((sql) => sql.includes('ADD CONSTRAINT'));
			const ownIndexes = PROJECT_COSTING_TABLES.flatMap((table) => [
				...(table.indexes ?? []),
				...(table.liveUniques ?? [])
			]);
			const ownForeignKeys = PROJECT_COSTING_TABLES.flatMap((table) => table.foreignKeys ?? []);

			expect(indexes).toHaveLength(ownIndexes.length + 4 * PROJECT_COSTING_TABLES.length);
			expect(foreignKeys).toHaveLength(ownForeignKeys.length + 2 * PROJECT_COSTING_TABLES.length);
			ownForeignKeys.forEach((key) => {
				const added = foreignKeys.find((sql) => sql.includes(quote(key.name)));
				expect(added).toContain(`REFERENCES ${quote(key.references)}`);
				expect(added).toContain(`ON DELETE ${key.onDelete}`);
			});
		});

		it('counts only rows that are not deleted in each live rule', () => {
			for (const table of PROJECT_COSTING_TABLES) {
				for (const unique of table.liveUniques ?? []) {
					const creation = statements.find((sql) =>
						sql.startsWith(`CREATE UNIQUE INDEX ${quote(unique.name)}`)
					);
					const rule = { postgres: 'WHERE "deletedAt" IS NULL', mysql: '`deletedKey`)' }[type];
					expect(creation).toContain(rule);
				}
			}
			const generated = statements.filter((sql) => sql.includes('`deletedKey` varchar(36) GENERATED ALWAYS AS'));
			const withLiveRules = PROJECT_COSTING_TABLES.filter((table) => table.liveUniques);
			expect(generated).toHaveLength({ postgres: 0, mysql: withLiveRules.length }[type]);
		});

		it('takes the lock of the set once per migration, on PostgreSQL', () => {
			const locks = statements.filter((sql) => sql.includes('pg_advisory_xact_lock'));

			expect(locks).toHaveLength({ postgres: TABLE_MIGRATIONS.length, mysql: 0 }[type]);
		});
	});
});
