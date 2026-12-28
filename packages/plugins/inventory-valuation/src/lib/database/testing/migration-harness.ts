import { randomUUID } from 'node:crypto';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';

type MigrationClass = new () => MigrationInterface;
type EntityClass = new () => object;

/** The platform tables the valuation tables reference, with the cascade that removes an organization with its tenant. */
const CREATE_PLATFORM_TABLES = [
	`CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)`,
	`CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, CONSTRAINT "FK_organization_tenant" FOREIGN KEY ("tenantId") REFERENCES "tenant" ("id") ON DELETE CASCADE)`
];

export const TENANT_ID = '6e000000-0000-4000-8000-000000000001';
export const ORGANIZATION_ID = '6e000000-0000-4000-8000-000000000002';
export const VARIANT_ID = '6e000000-0000-4000-8000-000000000003';

/** A SQLite database in memory with the tenant and organization of the rows a spec writes. */
export async function openSqliteDatabase(entities: EntityClass[] = []): Promise<DataSource> {
	const dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities, logging: false });
	await dataSource.initialize();
	for (const statement of CREATE_PLATFORM_TABLES) {
		await dataSource.query(statement);
	}
	await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT_ID]);
	await dataSource.query(`INSERT INTO "organization" ("id", "tenantId") VALUES (?, ?)`, [ORGANIZATION_ID, TENANT_ID]);
	return dataSource;
}

/** Runs `up` of each migration, in order; answers the statements it sent. */
export async function runUp(dataSource: DataSource, migrations: readonly MigrationClass[]): Promise<string[]> {
	const queryRunner = dataSource.createQueryRunner();
	// SQLite has one query runner for the whole data source, so the spy comes off again.
	const query = jest.spyOn(queryRunner, 'query');
	try {
		for (const migration of migrations) {
			await new migration().up(queryRunner);
		}
		return query.mock.calls.map(([sql]) => sql);
	} finally {
		query.mockRestore();
		await queryRunner.release();
	}
}

/** Runs `down` of each migration, the last one first. */
export async function runDown(dataSource: DataSource, migrations: readonly MigrationClass[]): Promise<void> {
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

/** Every table, index and trigger of a SQLite database, by name, with the statement that created it. */
export async function sqliteSchema(dataSource: DataSource): Promise<Record<string, string>> {
	const rows: Array<{ name: string; sql: string }> = await dataSource.query(
		`SELECT "name", "sql" FROM "sqlite_master" WHERE "sql" IS NOT NULL ORDER BY "name"`
	);
	return Object.fromEntries(rows.map((row) => [row.name, row.sql]));
}

/** The columns of a SQLite table, each with whether it takes a null. */
export async function sqliteColumns(dataSource: DataSource, table: string): Promise<Record<string, boolean>> {
	const rows: Array<{ name: string; notnull: number }> = await dataSource.query(`PRAGMA table_info("${table}")`);
	return Object.fromEntries(rows.map((row) => [row.name, row.notnull === 0]));
}

/** The foreign keys of a SQLite table: column, referenced table and delete rule. */
export async function sqliteForeignKeyRules(dataSource: DataSource, table: string): Promise<string[]> {
	const rows: Array<{ from: string; table: string; on_delete: string }> = await dataSource.query(
		`PRAGMA foreign_key_list("${table}")`
	);
	return rows.map((row) => `${row.from} -> ${row.table} ${row.on_delete}`).sort();
}

/** Builds a platform table again under its own name, as a core migration that changes one does on SQLite. */
export async function rebuildSqliteTable(dataSource: DataSource, table: string): Promise<void> {
	const { [table]: statement } = await sqliteSchema(dataSource);
	const temporary = `temporary_${table}`;
	await dataSource.query('PRAGMA foreign_keys = OFF');
	await dataSource.query(statement.replace(`"${table}"`, `"${temporary}"`));
	await dataSource.query(`INSERT INTO "${temporary}" SELECT * FROM "${table}"`);
	await dataSource.query(`DROP TABLE "${table}"`);
	await dataSource.query(`ALTER TABLE "${temporary}" RENAME TO "${table}"`);
	await dataSource.query('PRAGMA foreign_keys = ON');
}

/**
 * A query runner for a dialect this machine has no server for: it records each statement, every named lock is free and
 * every probe finds nothing, so the migration sends everything it would send to an empty database.
 */
export function recordingRunner(type: 'postgres' | 'mysql'): { queryRunner: QueryRunner; statements: string[] } {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => false,
		query: async (sql: string) => {
			statements.push(sql);
			if (sql.includes('GET_LOCK')) {
				return [{ acquired: 1 }];
			}
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

/** The statements `up` sends to an empty database of the dialect. */
export async function recordedUp(type: 'postgres' | 'mysql', migration: MigrationClass): Promise<string[]> {
	const { queryRunner, statements } = recordingRunner(type);
	await new migration().up(queryRunner);
	return schemaChanges(statements);
}

/** The statements `down` sends to a database of the dialect. */
export async function recordedDown(type: 'postgres' | 'mysql', migration: MigrationClass): Promise<string[]> {
	const { queryRunner, statements } = recordingRunner(type);
	await new migration().down(queryRunner);
	return schemaChanges(statements);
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

/** Marks a row deleted, as the platform's soft delete does. */
export async function softDelete(dataSource: DataSource, table: string, id: string): Promise<void> {
	await dataSource.query(`UPDATE "${table}" SET "deletedAt" = '2026-01-31 00:00:00' WHERE "id" = ?`, [id]);
}

export async function countRows(dataSource: DataSource, table: string): Promise<number> {
	const [row]: Array<{ total: number }> = await dataSource.query(`SELECT COUNT(*) AS "total" FROM "${table}"`);
	return row.total;
}
