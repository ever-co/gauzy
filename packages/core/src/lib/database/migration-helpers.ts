// cspell:ignore sqljs schemaname tablename conrelid relnamespace nspname relname conname xinfo
import { createHash } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { DatabaseTypeEnum } from '@gauzy/config';

/** The three SQL families Gauzy migrations are written for. */
export type MigrationDialect = 'postgres' | 'sqlite' | 'mysql';

/** A column type spelled once per dialect family, as each `CREATE TABLE` writes it. */
export interface MigrationColumnType {
	readonly postgres: string;
	readonly mysql: string;
	readonly sqlite: string;
}

export interface MigrationIndexSpec {
	readonly name: string;
	readonly columns: readonly string[];
	readonly unique?: boolean;
	/**
	 * A partial-index predicate for the two dialects that support one. MySQL has no partial indexes: a unique
	 * index with a predicate is created there as a plain index, and the caller keeps the rule it states (a row
	 * lock in its service, for example).
	 */
	readonly where?: { readonly postgres: string; readonly sqlite: string };
}

export interface MigrationForeignKeySpec {
	readonly name: string;
	readonly column: string;
	readonly references: string;
	/** `RESTRICT` refuses deleting a row that is still referenced. */
	readonly onDelete: 'CASCADE' | 'SET NULL' | 'RESTRICT';
	/**
	 * The update rule, `NO ACTION` when not stated. A core table states `CASCADE` on its organization key, as the
	 * base entity declares it, so TypeORM's schema diff finds nothing to change.
	 */
	readonly onUpdate?: 'CASCADE' | 'NO ACTION';
}

const SQLITE_DRIVERS: readonly string[] = [DatabaseTypeEnum.sqlite, DatabaseTypeEnum.betterSqlite3, 'sqljs'];
export const MYSQL_DRIVERS: readonly string[] = [DatabaseTypeEnum.mysql, 'mariadb'];

/**
 * The dialect family of the connection a migration runs on. Any other driver is refused: Gauzy supports these
 * three.
 */
export function migrationDialect(queryRunner: QueryRunner): MigrationDialect {
	// Read as a string: TypeORM names no 'sqlite' driver any more, while Gauzy's DB_TYPE=sqlite runs on better-sqlite3.
	const type = String(queryRunner.connection.options.type);
	if (type === DatabaseTypeEnum.postgres) {
		return 'postgres';
	}
	if (SQLITE_DRIVERS.includes(type)) {
		return 'sqlite';
	}
	if (MYSQL_DRIVERS.includes(type)) {
		return 'mysql';
	}
	throw new Error(`Unsupported database: ${type}`);
}

/** Quotes a table, column, index or constraint name for the dialect, doubling a delimiter inside the name. */
export function quoteIdentifierFor(dialect: MigrationDialect, name: string): string {
	if (dialect === 'mysql') {
		return `\`${name.replace(/`/g, '``')}\``;
	}
	return `"${name.replace(/"/g, '""')}"`;
}

/** SQLite compares identifiers without case, for ASCII letters only. */
function sameSqliteIdentifier(left: string, right: string): boolean {
	const foldAscii = (name: string) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
	return foldAscii(left) === foldAscii(right);
}

let savepointCount = 0;

/**
 * Runs one DDL statement, and accepts its failure when `isPresent` then finds the object it creates: the API and
 * the worker start together, and the other process may create it between the caller's probe and this statement.
 *
 * On PostgreSQL a failed statement aborts the surrounding transaction, so any probe after it would fail too and
 * hide the original error. Inside a transaction the statement therefore runs under a savepoint, rolled back
 * before the probe.
 */
async function runDdlAcceptingConcurrentCreation(
	queryRunner: QueryRunner,
	ddl: string,
	isPresent: () => Promise<boolean>
): Promise<void> {
	const usesSavepoint = migrationDialect(queryRunner) === 'postgres' && queryRunner.isTransactionActive === true;
	savepointCount += 1;
	const savepoint = `gauzy_migration_ddl_${savepointCount}`;
	if (usesSavepoint) {
		await queryRunner.query(`SAVEPOINT ${savepoint}`);
	}
	try {
		await queryRunner.query(ddl);
	} catch (error) {
		if (usesSavepoint) {
			await queryRunner.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
			await queryRunner.query(`RELEASE SAVEPOINT ${savepoint}`);
		}
		if (await isPresent()) {
			return;
		}
		throw error;
	}
	if (usesSavepoint) {
		await queryRunner.query(`RELEASE SAVEPOINT ${savepoint}`);
	}
}

/**
 * Serialises the migrations that share `key` on PostgreSQL, where several API and worker processes may start at
 * once. The lock is transaction-scoped and is released with the migration's transaction. Elsewhere it does
 * nothing: SQLite has one writer, and MySQL DDL is made safe by the existence probes of this file.
 *
 * @param key One name per migration set, for example `gauzy-procurement:migrations`.
 */
export async function lockMigrations(queryRunner: QueryRunner, key: string): Promise<void> {
	if (migrationDialect(queryRunner) !== 'postgres') {
		return;
	}
	await queryRunner.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
}

/** How long a MySQL migration waits for a named lock another process holds before it refuses to go on. */
export const MYSQL_MIGRATION_LOCK_TIMEOUT_SECONDS = 120;

/**
 * Runs `work` under a MySQL named lock, so that two processes running the same migration on one MySQL database run
 * its check and its write one after the other: MySQL has no transaction-scoped advisory lock, and a probe does not
 * stop two inserts of a row no unique index protects. The lock belongs to the connection and is released when
 * `work` ends, failed or not. A lock not obtained within the timeout refuses the migration. Elsewhere `work` runs
 * at once: PostgreSQL serializes through `lockMigrations`, and SQLite has one writer.
 *
 * @param name The lock's name, at most 64 characters, for example `gauzy-procurement:migrations`.
 */
export async function withMysqlNamedLock<T>(
	queryRunner: QueryRunner,
	name: string,
	work: () => Promise<T>
): Promise<T> {
	if (migrationDialect(queryRunner) !== 'mysql') {
		return work();
	}
	const [row] = await queryRunner.query('SELECT GET_LOCK(?, ?) AS `acquired`', [
		name,
		MYSQL_MIGRATION_LOCK_TIMEOUT_SECONDS
	]);
	if (Number(row?.acquired) !== 1) {
		throw new Error(`Could not acquire the MySQL migration lock ${name}.`);
	}
	try {
		return await work();
	} finally {
		await queryRunner.query('SELECT RELEASE_LOCK(?)', [name]);
	}
}

/** The longest name `databaseScopedMysqlLockName` builds: MySQL refuses lock names over 64 characters. */
const MYSQL_SCOPED_LOCK_NAME_MAX_LENGTH = 63;

/** Hex characters of the database name's SHA-256 a lock name keeps, fewer when its key leaves less room. */
const MYSQL_SCOPED_LOCK_DIGEST_LENGTH = 40;

/** The fewest hex characters a lock name keeps, so two databases never share one by chance. */
const MYSQL_SCOPED_LOCK_MIN_DIGEST_LENGTH = 16;

/**
 * The MySQL named lock of `key` for one database. Named locks are server-wide, so the name goes on with a digest of
 * the database's full name (MySQL refuses lock names over 64 characters): two databases on one server never wait for
 * each other, as on PostgreSQL, where advisory locks belong to one database.
 *
 * @param key The lock of a migration set, for example `gauzy-procurement:migrations`.
 * @param database The database's full name, as `DATABASE()` answers it.
 * @returns `<key>:<digest>`, at most 63 characters.
 */
export function databaseScopedMysqlLockName(key: string, database: string): string {
	const prefix = `${key}:`;
	const room = MYSQL_SCOPED_LOCK_NAME_MAX_LENGTH - prefix.length;
	const digestLength = Math.min(MYSQL_SCOPED_LOCK_DIGEST_LENGTH, room);
	if (digestLength < MYSQL_SCOPED_LOCK_MIN_DIGEST_LENGTH) {
		throw new Error(`The MySQL lock key ${key} is too long to name a lock per database.`);
	}
	const digest = createHash('sha256').update(database).digest('hex');
	return `${prefix}${digest.slice(0, digestLength)}`;
}

/**
 * The MySQL named lock of `key` for the database this session uses.
 *
 * @param queryRunner The migration's query runner, on MySQL.
 * @param key The lock of a migration set.
 */
export async function readDatabaseScopedMysqlLockName(queryRunner: QueryRunner, key: string): Promise<string> {
	const [row] = await queryRunner.query('SELECT DATABASE() AS `database`');
	const database = String(row?.database ?? '');
	return databaseScopedMysqlLockName(key, database);
}

/**
 * Runs `work` under the MySQL named lock of `key` for the database this session uses, so two processes that run the
 * same data step on one database run its reads and its inserts one after the other (see {@link withMysqlNamedLock}).
 * Elsewhere `work` runs at once: PostgreSQL serializes through `lockMigrations`, and SQLite has one writer.
 *
 * @param key The lock of a migration set, for example `gauzy-procurement:migrations`.
 */
export async function withDatabaseScopedMysqlLock<T>(
	queryRunner: QueryRunner,
	key: string,
	work: () => Promise<T>
): Promise<T> {
	if (migrationDialect(queryRunner) !== 'mysql') {
		return work();
	}
	const name = await readDatabaseScopedMysqlLockName(queryRunner, key);
	return withMysqlNamedLock(queryRunner, name, work);
}

/** Whether the table has a column of that name. */
export async function hasColumn(queryRunner: QueryRunner, table: string, column: string): Promise<boolean> {
	const dialect = migrationDialect(queryRunner);
	if (dialect === 'postgres') {
		const rows = await queryRunner.query(
			`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
			[table, column]
		);
		return rows.length > 0;
	}
	if (dialect === 'mysql') {
		const rows = await queryRunner.query(
			'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1',
			[table, column]
		);
		return rows.length > 0;
	}
	// `table_xinfo`, not `table_info`: the latter leaves generated columns out.
	const columns: Array<{ name: string }> = await queryRunner.query(
		`PRAGMA table_xinfo(${quoteIdentifierFor(dialect, table)})`
	);
	return columns.some((row) => sameSqliteIdentifier(row.name, column));
}

/** Whether the table has an index of that name. */
export async function hasIndex(queryRunner: QueryRunner, table: string, name: string): Promise<boolean> {
	const dialect = migrationDialect(queryRunner);
	if (dialect === 'postgres') {
		const rows = await queryRunner.query(
			`SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND tablename = $1 AND indexname = $2`,
			[table, name]
		);
		return rows.length > 0;
	}
	if (dialect === 'mysql') {
		const rows = await queryRunner.query(
			'SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1',
			[table, name]
		);
		return rows.length > 0;
	}
	const rows = await queryRunner.query(
		`SELECT 1 FROM sqlite_master WHERE type = 'index' AND tbl_name = ? COLLATE NOCASE AND name = ? COLLATE NOCASE`,
		[table, name]
	);
	return rows.length > 0;
}

/**
 * Whether the table has a constraint of that name. SQLite always answers `false`: its constraints are part of
 * `CREATE TABLE` and cannot be added afterwards.
 */
export async function hasConstraint(queryRunner: QueryRunner, table: string, name: string): Promise<boolean> {
	const dialect = migrationDialect(queryRunner);
	if (dialect === 'postgres') {
		const rows = await queryRunner.query(
			`SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = current_schema() AND t.relname = $1 AND c.conname = $2`,
			[table, name]
		);
		return rows.length > 0;
	}
	if (dialect === 'mysql') {
		const rows = await queryRunner.query(
			'SELECT 1 FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1',
			[table, name]
		);
		return rows.length > 0;
	}
	return false;
}

function partialIndexClause(dialect: MigrationDialect, spec: MigrationIndexSpec): string {
	if (dialect === 'mysql') {
		return '';
	}
	if (!spec.where) {
		return '';
	}
	return ` WHERE ${spec.where[dialect]}`;
}

function uniqueIndexKeyword(dialect: MigrationDialect, spec: MigrationIndexSpec): string {
	if (!spec.unique) {
		return '';
	}
	const isPartialOnMySQL = dialect === 'mysql' && Boolean(spec.where);
	if (isPartialOnMySQL) {
		return '';
	}
	return 'UNIQUE ';
}

/** Creates the index unless it exists, so running the migration again issues no DDL. */
export async function createIndexIfMissing(
	queryRunner: QueryRunner,
	table: string,
	spec: MigrationIndexSpec
): Promise<void> {
	if (await hasIndex(queryRunner, table, spec.name)) {
		return;
	}
	const dialect = migrationDialect(queryRunner);
	const columns = spec.columns.map((column) => quoteIdentifierFor(dialect, column)).join(', ');
	const unique = uniqueIndexKeyword(dialect, spec);
	const partial = partialIndexClause(dialect, spec);
	const indexName = quoteIdentifierFor(dialect, spec.name);
	const tableName = quoteIdentifierFor(dialect, table);
	await runDdlAcceptingConcurrentCreation(
		queryRunner,
		`CREATE ${unique}INDEX ${indexName} ON ${tableName} (${columns})${partial}`,
		() => hasIndex(queryRunner, table, spec.name)
	);
}

/** Adds a nullable column unless it exists, so running the migration again issues no DDL. */
export async function addColumnIfMissing(
	queryRunner: QueryRunner,
	table: string,
	column: string,
	type: MigrationColumnType
): Promise<void> {
	if (await hasColumn(queryRunner, table, column)) {
		return;
	}
	const dialect = migrationDialect(queryRunner);
	const tableName = quoteIdentifierFor(dialect, table);
	const columnName = quoteIdentifierFor(dialect, column);
	await runDdlAcceptingConcurrentCreation(
		queryRunner,
		`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${type[dialect]}`,
		() => hasColumn(queryRunner, table, column)
	);
}

/**
 * Adds a foreign key unless it exists, on PostgreSQL and MySQL. SQLite is skipped: it declares foreign keys in
 * `CREATE TABLE` only (see `sqliteTenantOrganizationForeignKeys`).
 */
export async function addForeignKeyIfMissing(
	queryRunner: QueryRunner,
	table: string,
	foreignKey: MigrationForeignKeySpec
): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	if (dialect === 'sqlite') {
		return;
	}
	if (await hasConstraint(queryRunner, table, foreignKey.name)) {
		return;
	}
	const tableName = quoteIdentifierFor(dialect, table);
	const constraintName = quoteIdentifierFor(dialect, foreignKey.name);
	const columnName = quoteIdentifierFor(dialect, foreignKey.column);
	const referencedTable = quoteIdentifierFor(dialect, foreignKey.references);
	const referencedId = quoteIdentifierFor(dialect, 'id');
	const onUpdate = updateRuleOf(foreignKey);
	await runDdlAcceptingConcurrentCreation(
		queryRunner,
		`ALTER TABLE ${tableName} ADD CONSTRAINT ${constraintName} FOREIGN KEY (${columnName}) REFERENCES ${referencedTable}(${referencedId}) ON DELETE ${foreignKey.onDelete} ON UPDATE ${onUpdate}`,
		() => hasConstraint(queryRunner, table, foreignKey.name)
	);
}

/** Drops the table if it exists; its indexes and constraints go with it. Meant for a migration's `down`. */
export async function dropTableIfExists(queryRunner: QueryRunner, table: string): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	await queryRunner.query(`DROP TABLE IF EXISTS ${quoteIdentifierFor(dialect, table)}`);
}

const TENANT_ORGANIZATION_BASE_COLUMNS: Readonly<Record<MigrationDialect, string>> = {
	postgres: `"deletedAt" TIMESTAMP, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "createdByUserId" uuid, "updatedByUserId" uuid, "deletedByUserId" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "isActive" boolean DEFAULT true, "isArchived" boolean DEFAULT false, "archivedAt" TIMESTAMP, "tenantId" uuid, "organizationId" uuid`,
	mysql: '`deletedAt` datetime(6) NULL, `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6), `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6), `createdByUserId` varchar(36) NULL, `updatedByUserId` varchar(36) NULL, `deletedByUserId` varchar(36) NULL, `id` varchar(36) NOT NULL, `isActive` tinyint NULL DEFAULT 1, `isArchived` tinyint NULL DEFAULT 0, `archivedAt` datetime NULL, `tenantId` varchar(36) NULL, `organizationId` varchar(36) NULL',
	sqlite: `"deletedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "createdByUserId" varchar, "updatedByUserId" varchar, "deletedByUserId" varchar, "id" varchar PRIMARY KEY NOT NULL, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0), "archivedAt" datetime, "tenantId" varchar, "organizationId" varchar`
};

/**
 * The columns of `TenantOrganizationBaseEntity`, as the dialect's `CREATE TABLE` spells them in the platform's
 * own migrations. PostgreSQL and MySQL tables still declare their primary key on `id`.
 */
export function tenantOrganizationBaseColumns(dialect: MigrationDialect): string {
	return TENANT_ORGANIZATION_BASE_COLUMNS[dialect];
}

/** The tenant, organization, active and archived indexes every tenant-scoped table carries. */
export function tenantOrganizationBaseIndexes(prefix: string): MigrationIndexSpec[] {
	return [
		{ name: `IDX_${prefix}_tenant`, columns: ['tenantId'] },
		{ name: `IDX_${prefix}_organization`, columns: ['organizationId'] },
		{ name: `IDX_${prefix}_is_active`, columns: ['isActive'] },
		{ name: `IDX_${prefix}_is_archived`, columns: ['isArchived'] }
	];
}

/** The tenant and organization foreign keys: deleting either one deletes the rows that belong to it. */
export function tenantOrganizationForeignKeys(prefix: string): MigrationForeignKeySpec[] {
	return [
		{ name: `FK_${prefix}_tenant`, column: 'tenantId', references: 'tenant', onDelete: 'CASCADE' },
		{ name: `FK_${prefix}_organization`, column: 'organizationId', references: 'organization', onDelete: 'CASCADE' }
	];
}

/** The same foreign keys, written inline for a SQLite `CREATE TABLE`. */
export function sqliteTenantOrganizationForeignKeys(prefix: string): string {
	return sqliteForeignKeys(tenantOrganizationForeignKeys(prefix));
}

/** Foreign keys written inline for a SQLite `CREATE TABLE`, which declares them there only. */
export function sqliteForeignKeys(foreignKeys: readonly MigrationForeignKeySpec[]): string {
	return foreignKeys.map(sqliteForeignKeyClause).join(', ');
}

function sqliteForeignKeyClause(foreignKey: MigrationForeignKeySpec): string {
	const name = quoteIdentifierFor('sqlite', foreignKey.name);
	const column = quoteIdentifierFor('sqlite', foreignKey.column);
	const references = quoteIdentifierFor('sqlite', foreignKey.references);
	const onUpdate = updateRuleOf(foreignKey);
	return `CONSTRAINT ${name} FOREIGN KEY (${column}) REFERENCES ${references} ("id") ON DELETE ${foreignKey.onDelete} ON UPDATE ${onUpdate}`;
}

function updateRuleOf(foreignKey: MigrationForeignKeySpec): string {
	return foreignKey.onUpdate ?? 'NO ACTION';
}
