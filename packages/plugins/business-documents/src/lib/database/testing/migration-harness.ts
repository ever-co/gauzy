import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';

/** The platform tables the engine's tables reference, with the column their foreign keys name. */
const CREATE_PLATFORM_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar)`
];

export const TENANT_ID = '6d000000-0000-4000-8000-000000000001';
export const ORGANIZATION_ID = '6d000000-0000-4000-8000-000000000002';

/** A SQLite file database with the tenant and organization of the rows a spec writes. */
export async function openSqliteDatabase(dir: string): Promise<DataSource> {
	const dataSource = new DataSource({
		type: 'better-sqlite3',
		database: join(dir, `${randomUUID()}.sqlite3`),
		logging: false
	});
	await dataSource.initialize();
	for (const statement of CREATE_PLATFORM_TABLES) {
		await dataSource.query(statement);
	}
	await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT_ID]);
	await dataSource.query(`INSERT INTO "organization" ("id", "tenantId") VALUES (?, ?)`, [ORGANIZATION_ID, TENANT_ID]);
	return dataSource;
}

/** Runs `up` of each migration, in order, on its own query runner; answers the statements of the last run. */
export async function runUp(
	dataSource: DataSource,
	migrations: ReadonlyArray<new () => MigrationInterface>
): Promise<string[]> {
	const queryRunner = dataSource.createQueryRunner();
	const statements: string[] = [];
	const query = queryRunner.query.bind(queryRunner);
	queryRunner.query = (async (sql: string, parameters?: unknown[]) => {
		statements.push(sql);
		return query(sql, parameters);
	}) as QueryRunner['query'];
	try {
		for (const migration of migrations) {
			await new migration().up(queryRunner);
		}
	} finally {
		await queryRunner.release();
	}
	return statements;
}

/** Runs `down` of each migration, the last one first. */
export async function runDown(
	dataSource: DataSource,
	migrations: ReadonlyArray<new () => MigrationInterface>
): Promise<void> {
	const queryRunner = dataSource.createQueryRunner();
	try {
		for (const migration of [...migrations].reverse()) {
			await new migration().down(queryRunner);
		}
	} finally {
		await queryRunner.release();
	}
}

/** The statements that change the schema. */
export function schemaChanges(statements: readonly string[]): string[] {
	return statements.filter((sql) => /^\s*(CREATE|ALTER|DROP)\b/i.test(sql));
}

export async function sqliteTables(dataSource: DataSource): Promise<string[]> {
	const rows: Array<{ name: string }> = await dataSource.query(
		`SELECT "name" FROM "sqlite_master" WHERE "type" = 'table' AND "name" NOT LIKE 'sqlite_%' ORDER BY "name"`
	);
	return rows.map((row) => row.name);
}

/** The columns of a SQLite table, in their order. */
export async function sqliteColumns(dataSource: DataSource, table: string): Promise<string[]> {
	const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("${table}")`);
	return rows.map((row) => row.name);
}

/** The indexes of a SQLite table by name, with the statement that created each. */
export async function sqliteIndexes(dataSource: DataSource, table: string): Promise<Record<string, string>> {
	const rows: Array<{ name: string; sql: string | null }> = await dataSource.query(
		`SELECT "name", "sql" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = ? AND "sql" IS NOT NULL`,
		[table]
	);
	return Object.fromEntries(rows.map((row) => [row.name, row.sql ?? '']));
}

/** The foreign keys of a SQLite table: column, referenced table and delete rule. */
export async function sqliteForeignKeyRules(dataSource: DataSource, table: string): Promise<string[]> {
	const rows: Array<{ from: string; table: string; on_delete: string }> = await dataSource.query(
		`PRAGMA foreign_key_list("${table}")`
	);
	return rows.map((row) => `${row.from} -> ${row.table} ${row.on_delete}`).sort();
}

/**
 * A query runner for a dialect this machine has no server for: it records each statement, and every probe finds
 * nothing, so the migration sends everything it would send to an empty database.
 */
export function recordingRunner(type: 'postgres' | 'mysql'): { queryRunner: QueryRunner; statements: string[] } {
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

/** Inserts one row of the spec's tenant and organization, with a new id unless the values name one. */
export async function insertRow(
	dataSource: DataSource,
	table: string,
	values: Record<string, unknown>
): Promise<string> {
	const row: Record<string, unknown> = {
		id: randomUUID(),
		tenantId: TENANT_ID,
		organizationId: ORGANIZATION_ID,
		...values
	};
	const columns = Object.keys(row);
	const names = columns.map((column) => `"${column}"`).join(', ');
	const placeholders = columns.map(() => '?').join(', ');
	await dataSource.query(`INSERT INTO "${table}" (${names}) VALUES (${placeholders})`, Object.values(row));
	return String(row['id']);
}

/** Whether a promise was refused by the database. */
export async function isRefused(write: Promise<unknown>): Promise<boolean> {
	try {
		await write;
		return false;
	} catch {
		return true;
	}
}
