// cspell:ignore xinfo autoindex
/**
 * The report builder's table migrations on a real SQLite database (up, up again, down, up again, and the cascades
 * their foreign keys declare), and spelled for PostgreSQL and MySQL through a runner that records each statement.
 *
 * `@gauzy/core` is the shared migration helpers here: its barrel boots the whole application graph, and the
 * migrations call nothing else in it.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { REPORT_BUILDER_LIMITS } from '@gauzy/contracts';
import {
	CreateReportDefinitionTables1791000037100,
	REPORT_DEFINITION_TABLES
} from './migrations/1791000037100-CreateReportDefinitionTables';
import {
	CreateReportRunTables1791000037110,
	REPORT_RUN_TABLES
} from './migrations/1791000037110-CreateReportRunTables';
import {
	CreateReportSnapshotTables1791000037120,
	REPORT_SNAPSHOT_TABLES
} from './migrations/1791000037120-CreateReportSnapshotTables';
import {
	CreateReportScheduleTables1791000037130,
	REPORT_SCHEDULE_TABLES
} from './migrations/1791000037130-CreateReportScheduleTables';
import {
	CreateReportDashboardTables1791000037140,
	REPORT_DASHBOARD_TABLES
} from './migrations/1791000037140-CreateReportDashboardTables';
import { REPORT_BUILDER_MIGRATIONS } from './report-builder-migrations';
import { IReportBuilderTable } from './report-builder-tables';

interface IMigrationCase {
	readonly migration: new () => MigrationInterface;
	readonly tables: readonly IReportBuilderTable[];
}

/** Every table migration of the plugin, in timestamp order, with the tables it creates. */
const TABLE_MIGRATIONS: readonly IMigrationCase[] = [
	{ migration: CreateReportDefinitionTables1791000037100, tables: REPORT_DEFINITION_TABLES },
	{ migration: CreateReportRunTables1791000037110, tables: REPORT_RUN_TABLES },
	{ migration: CreateReportSnapshotTables1791000037120, tables: REPORT_SNAPSHOT_TABLES },
	{ migration: CreateReportScheduleTables1791000037130, tables: REPORT_SCHEDULE_TABLES },
	{ migration: CreateReportDashboardTables1791000037140, tables: REPORT_DASHBOARD_TABLES }
];

const ALL_TABLES = TABLE_MIGRATIONS.flatMap((entry) => entry.tables);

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
const PLATFORM_TABLES = ['tenant', 'organization', 'user', 'role', 'dashboard'];

/** The unique keys a tenant's own rows (no organization) share, with the required values of one row. */
const TENANT_WIDE_KEYS = [
	{
		table: 'report_definition',
		index: 'UQ_report_definition_key',
		values: { key: 'u:same', name: 'Same', datasetKey: 'sales.deals', document: '{}' }
	},
	{
		table: 'report_measure',
		index: 'UQ_report_measure_key',
		values: { datasetKey: 'sales.deals', key: 'weighted_value', expression: 'value * probability' }
	},
	{
		table: 'report_user_setting',
		index: 'UQ_report_user_setting',
		values: { userId: 'marie', definitionKey: 'sales.pipeline_by_owner' }
	},
	{
		table: 'report_snapshot',
		index: 'UQ_report_snapshot_name',
		values: {
			datasetKey: 'sales.deals',
			name: 'Pipeline by month',
			dimensions: '[]',
			grain: 'MONTH',
			measures: '[]',
			refresh: 'DAILY'
		}
	},
	{ table: 'report_home', index: 'UQ_report_home_role', values: { roleId: 'manager', dashboardId: 'sales' } }
];

/** The columns holding a key whose length the contract caps (`REPORT_BUILDER_LIMITS.keyLength`). */
const CONTRACT_KEY_COLUMNS = ['key', 'datasetKey', 'definitionKey', 'baseKey', 'templateKey'];

/** The nil UUID a missing organization counts as in those keys. */
const NO_ORGANIZATION = '00000000-0000-0000-0000-000000000000';

/** The length of a `varchar(n)` type as SQLite spells it, or nothing for another type. */
function varcharLength(type: string): string | undefined {
	const length = /^varchar\((\d+)\)/.exec(type);
	return length?.[1];
}

function runMigrationsUp(queryRunner: QueryRunner, cases: readonly IMigrationCase[]): Promise<void> {
	return cases.reduce(async (previous, entry) => {
		await previous;
		await new entry.migration().up(queryRunner);
	}, Promise.resolve());
}

function runMigrationsDown(queryRunner: QueryRunner, cases: readonly IMigrationCase[]): Promise<void> {
	return [...cases].reverse().reduce(async (previous, entry) => {
		await previous;
		await new entry.migration().down(queryRunner);
	}, Promise.resolve());
}

/** A PostgreSQL or MySQL runner that records each statement and answers every probe "not there yet". */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		query: jest.fn(async (sql: string) => {
			statements.push(sql);
			return [];
		})
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('report builder table migrations', () => {
	it('are registered with the plugin in timestamp order', () => {
		const registered = REPORT_BUILDER_MIGRATIONS.map((migration) => new migration().name);
		const tableMigrations = TABLE_MIGRATIONS.map((entry) => new entry.migration().name);

		expect(registered.filter((name) => tableMigrations.includes(name))).toEqual(tableMigrations);
		const timestamps = registered.map((name) => name.slice(-13));
		expect([...timestamps].sort()).toEqual(timestamps);
	});

	it('stores every dataset, definition, measure or template key at the length a document may use', () => {
		const keyColumns = ALL_TABLES.flatMap((spec) =>
			spec.columns
				.filter((column) => CONTRACT_KEY_COLUMNS.includes(column.name))
				.map((column) => `${spec.table}.${column.name} ${varcharLength(column.type.sqlite)}`)
		);
		const contractLength = String(REPORT_BUILDER_LIMITS.keyLength);

		expect(keyColumns).toContain(`report_measure.key ${contractLength}`);
		expect(keyColumns.filter((column) => !column.endsWith(` ${contractLength}`))).toEqual([]);
	});

	describe('on SQLite', () => {
		let dataSource: DataSource;
		let queryRunner: QueryRunner;
		let dbPath: string;

		const columnsOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_xinfo("${table}")`);
			return rows.map((row) => row.name);
		};
		const indexesOf = async (table: string): Promise<Array<{ name: string; unique: number }>> => {
			const rows: Array<{ name: string; unique: number }> = await dataSource.query(
				`PRAGMA index_list("${table}")`
			);
			return rows
				.filter((row) => !row.name.startsWith('sqlite_autoindex'))
				.map(({ name, unique }) => ({ name, unique }));
		};
		const foreignKeysOf = async (table: string): Promise<string[]> => {
			const rows: Array<{ table: string; from: string; on_delete: string }> = await dataSource.query(
				`PRAGMA foreign_key_list("${table}")`
			);
			return rows.map((row) => `${row.from} -> ${row.table} ${row.on_delete}`).sort();
		};
		const tablesInDatabase = async (): Promise<string[]> => {
			const rows: Array<{ name: string }> = await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" LIKE 'report_%' ORDER BY "name"`
			);
			return rows.map((row) => row.name);
		};
		const schemaOf = async () => {
			const schema: Record<string, unknown> = {};
			for (const spec of ALL_TABLES) {
				schema[spec.table] = {
					columns: await columnsOf(spec.table),
					indexes: await indexesOf(spec.table),
					foreignKeys: await foreignKeysOf(spec.table)
				};
			}
			return schema;
		};

		beforeEach(async () => {
			dbPath = path.join(
				os.tmpdir(),
				`gauzy-report-builder-tables-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
			);
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: dbPath,
				synchronize: false,
				logging: false
			});
			await dataSource.initialize();
			for (const table of PLATFORM_TABLES) {
				await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
			}
			queryRunner = dataSource.createQueryRunner();
		});

		afterEach(async () => {
			await queryRunner?.release();
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			fs.rmSync(dbPath, { force: true });
		});

		it.each(ALL_TABLES.map((spec) => ({ table: spec.table, spec })))(
			'creates $table with the base columns, its own columns, indexes and foreign keys',
			async ({ table, spec }) => {
				await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);

				expect(await columnsOf(table)).toEqual([...BASE_COLUMNS, ...spec.columns.map((column) => column.name)]);
				const indexes = await indexesOf(table);
				for (const index of spec.indexes) {
					expect(indexes).toContainEqual({ name: index.name, unique: Number(index.unique === true) });
				}
				expect(indexes.map((index) => index.name)).toEqual(
					expect.arrayContaining([`IDX_${spec.prefix}_tenant`, `IDX_${spec.prefix}_organization`])
				);
				const ownForeignKeys = spec.foreignKeys.map((fk) => `${fk.column} -> ${fk.references} ${fk.onDelete}`);
				expect(await foreignKeysOf(table)).toEqual(
					[...ownForeignKeys, 'organizationId -> organization CASCADE', 'tenantId -> tenant CASCADE'].sort()
				);
			}
		);

		it('changes nothing when it runs a second time', async () => {
			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);
			const before = await schemaOf();
			const query = jest.spyOn(queryRunner, 'query');

			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);

			const creations = query.mock.calls.filter(([sql]) =>
				/^(CREATE INDEX|CREATE UNIQUE INDEX|ALTER TABLE)/.test(String(sql))
			);
			expect(creations).toEqual([]);
			expect(await schemaOf()).toEqual(before);
		});

		it('drops its tables on the way down, leaves the platform tables, and comes back up the same', async () => {
			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);
			const before = await schemaOf();

			await runMigrationsDown(queryRunner, TABLE_MIGRATIONS);

			expect(await tablesInDatabase()).toEqual([]);
			const platform: Array<{ name: string }> = await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' ORDER BY "name"`
			);
			expect(platform.map((row) => row.name)).toEqual([...PLATFORM_TABLES].sort());

			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);

			expect(await schemaOf()).toEqual(before);
		});

		it("deletes a definition's versions with it, and keeps the definition of a removed owner", async () => {
			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);
			await dataSource.query('PRAGMA foreign_keys = ON');
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await dataSource.query(`INSERT INTO "user" ("id") VALUES ('marie')`);
			await dataSource.query(
				`INSERT INTO "report_definition" ("id", "tenantId", "key", "name", "datasetKey", "document", "ownerUserId") VALUES ('d1', 'acme', 'u:d1', 'Pipeline by owner', 'sales.deals', '{}', 'marie')`
			);
			await dataSource.query(
				`INSERT INTO "report_definition_version" ("id", "tenantId", "definitionId", "version", "document") VALUES ('v1', 'acme', 'd1', 1, '{}')`
			);

			await dataSource.query(`DELETE FROM "user" WHERE "id" = 'marie'`);
			const kept = await dataSource.query(
				`SELECT "id", "ownerUserId", "version", "status", "visibility", "isHeavy" FROM "report_definition"`
			);
			expect(kept).toEqual([
				{ id: 'd1', ownerUserId: null, version: 1, status: 'ACTIVE', visibility: 'PRIVATE', isHeavy: 0 }
			]);

			await dataSource.query(`DELETE FROM "report_definition" WHERE "id" = 'd1'`);
			expect(await dataSource.query(`SELECT "id" FROM "report_definition_version"`)).toEqual([]);
		});

		it('refuses a second definition with the same key in one organization', async () => {
			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await dataSource.query(`INSERT INTO "organization" ("id") VALUES ('acme-hq')`);
			const insert = (id: string) =>
				dataSource.query(
					`INSERT INTO "report_definition" ("id", "tenantId", "organizationId", "key", "name", "datasetKey", "document") VALUES ('${id}', 'acme', 'acme-hq', 'u:same', 'Same', 'sales.deals', '{}')`
				);

			await insert('d1');

			await expect(insert('d2')).rejects.toThrow(/UNIQUE/);
		});

		it("keeps a user's settings of one definition key in each organization, and one per organization", async () => {
			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);
			await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
			await dataSource.query(`INSERT INTO "organization" ("id") VALUES ('acme-hq'), ('acme-labs')`);
			await dataSource.query(`INSERT INTO "user" ("id") VALUES ('marie')`);
			const insert = (id: string, organizationId: string) =>
				dataSource.query(
					`INSERT INTO "report_user_setting" ("id", "tenantId", "organizationId", "userId", "definitionKey") VALUES (?, 'acme', ?, 'marie', 'sales.pipeline_by_owner')`,
					[id, organizationId]
				);

			await insert('s1', 'acme-hq');
			await insert('s2', 'acme-labs');

			await expect(insert('s3', 'acme-hq')).rejects.toThrow(/UNIQUE/);
		});

		it.each(TENANT_WIDE_KEYS)(
			"refuses a second tenant-wide row of $table with the same key, and keeps an organization's own",
			async ({ table, values }) => {
				await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);
				await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme')`);
				await dataSource.query(`INSERT INTO "organization" ("id") VALUES ('acme-hq')`);
				await dataSource.query(`INSERT INTO "role" ("id") VALUES ('manager')`);
				await dataSource.query(`INSERT INTO "dashboard" ("id") VALUES ('sales')`);
				await dataSource.query(`INSERT INTO "user" ("id") VALUES ('marie')`);
				const names = Object.keys(values);
				const columns = ['id', 'tenantId', 'organizationId', ...names].map((name) => `"${name}"`).join(', ');
				const placeholders = ['?', '?', '?', ...names.map(() => '?')].join(', ');
				const insert = (id: string, organizationId: string | null) =>
					dataSource.query(`INSERT INTO "${table}" (${columns}) VALUES (${placeholders})`, [
						id,
						'acme',
						organizationId,
						...Object.values(values)
					]);

				await insert('r1', null);
				await insert('r2', 'acme-hq');

				await expect(insert('r3', null)).rejects.toThrow(/UNIQUE/);
			}
		);
	});

	describe.each(['postgres', 'mysql'] as const)('on %s', (type) => {
		const DIALECT = {
			postgres: {
				quote: (name: string) => `"${name}"`,
				locksPerMigration: 1,
				primaryKey: (prefix: string) => `CONSTRAINT "PK_${prefix}" PRIMARY KEY ("id")`
			},
			mysql: {
				quote: (name: string) => `\`${name}\``,
				locksPerMigration: 0,
				primaryKey: () => 'PRIMARY KEY (`id`)) ENGINE=InnoDB'
			}
		}[type];

		it('takes the set lock on PostgreSQL only, and creates each table with its quoted columns and primary key', async () => {
			const { queryRunner, statements } = recordingRunner(type);

			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);

			const locks = statements.filter((sql) => sql.includes('pg_advisory_xact_lock'));
			expect(locks).toHaveLength(DIALECT.locksPerMigration * TABLE_MIGRATIONS.length);
			const creations = statements.filter((sql) => sql.startsWith('CREATE TABLE IF NOT EXISTS'));
			expect(creations).toHaveLength(ALL_TABLES.length);
			for (const spec of ALL_TABLES) {
				const creation = creations.find((sql) =>
					sql.startsWith(`CREATE TABLE IF NOT EXISTS ${DIALECT.quote(spec.table)} (`)
				);
				expect(creation).toBeDefined();
				expect(creation).toContain(DIALECT.primaryKey(spec.prefix));
				for (const column of spec.columns) {
					expect(creation).toContain(`${DIALECT.quote(column.name)} ${column.type[type]}`);
				}
			}
		});

		it('adds each foreign key and index once, after its table', async () => {
			const { queryRunner, statements } = recordingRunner(type);

			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);

			const foreignKeys = statements.filter((sql) => sql.includes('ADD CONSTRAINT'));
			const expectedForeignKeys = ALL_TABLES.reduce((count, spec) => count + spec.foreignKeys.length + 2, 0);
			expect(foreignKeys).toHaveLength(expectedForeignKeys);
			const indexes = statements.filter((sql) => /^CREATE (UNIQUE )?INDEX/.test(sql));
			const expectedIndexes = ALL_TABLES.reduce((count, spec) => count + spec.indexes.length + 4, 0);
			expect(indexes).toHaveLength(expectedIndexes);
		});

		it('counts a missing organization as the nil UUID in the unique keys a tenant shares', async () => {
			const { queryRunner, statements } = recordingRunner(type);

			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);

			const organizationKey = {
				postgres: `COALESCE("organizationId", '${NO_ORGANIZATION}')`,
				mysql: '`organizationKey`'
			}[type];
			for (const { table, index } of TENANT_WIDE_KEYS) {
				const creation = statements.find((sql) =>
					sql.startsWith(`CREATE UNIQUE INDEX ${DIALECT.quote(index)}`)
				);
				expect(creation).toContain(
					`ON ${DIALECT.quote(table)} (${DIALECT.quote('tenantId')}, ${organizationKey}, `
				);
			}
		});

		it('keeps the organization key of MySQL beside the tables whose unique keys use it', async () => {
			const { queryRunner, statements } = recordingRunner(type);

			await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);

			const generatedKey = `\`organizationKey\` varchar(36) GENERATED ALWAYS AS (IFNULL(\`organizationId\`, '${NO_ORGANIZATION}')) VIRTUAL`;
			const tablesWithKey = statements
				.filter((sql) => sql.includes(generatedKey))
				.map((sql) => /^CREATE TABLE IF NOT EXISTS [`"](\w+)[`"]/.exec(sql)?.[1]);
			const expected = {
				postgres: [],
				mysql: TENANT_WIDE_KEYS.map((key) => key.table)
			}[type];
			expect(tablesWithKey).toEqual(expected);
		});
	});

	it('gives no MySQL table a STORED generated column over a column whose foreign key cascades or sets null', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await runMigrationsUp(queryRunner, TABLE_MIGRATIONS);

		const storedBases = storedGeneratedBaseColumns(statements);
		const actingKeys = statements.flatMap(foreignKeyThatWritesChild);
		expect(actingKeys.map((key) => key.column)).toEqual(
			expect.arrayContaining(['tenantId', 'organizationId', 'ownerUserId', 'definitionId'])
		);
		const refused = actingKeys.filter((key) => storedBases.get(key.table)?.has(key.column));
		expect(refused).toEqual([]);
	});
});

/** The columns each table's STORED generated columns read, from its MySQL `CREATE TABLE` statement. */
function storedGeneratedBaseColumns(statements: readonly string[]): Map<string, Set<string>> {
	const bases = new Map<string, Set<string>>();
	for (const sql of statements) {
		const table = /^CREATE TABLE IF NOT EXISTS `(\w+)`/.exec(sql)?.[1];
		if (!table) {
			continue;
		}
		const columns = new Set<string>();
		for (const [, expression] of sql.matchAll(/GENERATED ALWAYS AS \((.+?)\) STORED/g)) {
			for (const [, column] of expression.matchAll(/`(\w+)`/g)) {
				columns.add(column);
			}
		}
		bases.set(table, columns);
	}
	return bases;
}

/**
 * A MySQL foreign key whose delete or update rule writes the child row (`CASCADE`, `SET NULL`, `SET DEFAULT`):
 * InnoDB refuses those on a base column of a STORED generated column.
 */
function foreignKeyThatWritesChild(sql: string): Array<{ table: string; column: string }> {
	const foreignKey =
		/^ALTER TABLE `(\w+)` ADD CONSTRAINT `\w+` FOREIGN KEY \(`(\w+)`\).* ON DELETE (.+) ON UPDATE (.+)$/;
	const match = foreignKey.exec(sql);
	if (!match) {
		return [];
	}
	const [, table, column, onDelete, onUpdate] = match;
	const writesChild = (rule: string) => ['CASCADE', 'SET NULL', 'SET DEFAULT'].includes(rule);
	const isActing = writesChild(onDelete) || writesChild(onUpdate);
	if (!isActing) {
		return [];
	}
	return [{ table, column }];
}
