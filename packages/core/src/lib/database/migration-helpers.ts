// cspell:ignore sqljs schemaname tablename conrelid relnamespace nspname relname conname xinfo
import { createHash, randomUUID } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import { DatabaseTypeEnum } from '@gauzy/config';
import { PermissionsEnum } from '@gauzy/contracts';
import type { PluginPermissionContribution } from '@gauzy/plugin';
import { DEFAULT_ROLE_PERMISSIONS } from '../role-permission/default-role-permissions';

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
 * @param name The lock's name, at most 64 characters. Named locks are server-wide: a migration set takes its lock
 * through {@link withDatabaseScopedMysqlLock}, so two databases on one server do not wait for each other.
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
 * Changes what SQLite cannot alter in place, such as a column that may now be empty or a constraint `CREATE TABLE`
 * declares: the table is copied under its changed definition, dropped and replaced by the copy, and its indexes and
 * triggers are created again. The definition is the table's own current one with `change` applied, never one restated
 * by hand, which could leave out a column added since.
 *
 * The old table is dropped before the copy takes its name, so the foreign keys other tables have on it stay as they are.
 * Foreign keys must be off, as TypeORM turns them off around migrations: with them on, SQLite deletes the rows that
 * reference the dropped ones.
 *
 * @param table The table. Its columns stay the same.
 * @param change Answers the changed `CREATE TABLE` statement.
 * @throws Error when the table is missing, or `change` changed nothing: the definition is not the one it was written for.
 */
export async function rebuildSqliteTable(
	queryRunner: QueryRunner,
	table: string,
	change: (definition: string) => string
): Promise<void> {
	const [current]: Array<{ sql: string }> = await queryRunner.query(
		`SELECT "sql" FROM "sqlite_master" WHERE "type" = 'table' AND "name" = ?`,
		[table]
	);
	if (!current?.sql) {
		throw new Error(`Cannot rebuild ${table}: the table was not found.`);
	}
	const definition = change(current.sql);
	if (definition === current.sql) {
		throw new Error(`Cannot rebuild ${table}: its definition holds nothing to change: ${current.sql}`);
	}

	// Dropping the table drops both. An index SQLite made for a constraint has no statement: the copy makes its own.
	const indexesAndTriggers: Array<{ sql: string }> = await queryRunner.query(
		`SELECT "sql" FROM "sqlite_master" WHERE "type" IN ('index', 'trigger') AND "tbl_name" = ? AND "sql" IS NOT NULL ORDER BY "type"`,
		[table]
	);
	// `table_info` leaves generated columns out, which the copy computes itself.
	const columns: Array<{ name: string }> = await queryRunner.query(`PRAGMA table_info("${table}")`);
	const columnList = columns.map(({ name }) => `"${name}"`).join(', ');
	const copy = `temporary_${table}`;

	await queryRunner.query(
		definition.replace(/^CREATE TABLE\s+("[^"]+"|'[^']+'|`[^`]+`|\w+)/i, `CREATE TABLE "${copy}"`)
	);
	await queryRunner.query(`INSERT INTO "${copy}" (${columnList}) SELECT ${columnList} FROM "${table}"`);
	await queryRunner.query(`DROP TABLE "${table}"`);
	await queryRunner.query(`ALTER TABLE "${copy}" RENAME TO "${table}"`);
	for (const { sql } of indexesAndTriggers) {
		await queryRunner.query(sql);
	}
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

/** The permissions each role name receives in every tenant. */
export type RoleGrants = Readonly<Record<string, readonly string[]>>;

/** A date as a driver reads it: a `Date`, epoch milliseconds, or text (SQLite). */
type StoredDate = string | number | Date;

interface ITenantRole {
	id: string;
	tenantId: string;
	name: string;
	createdAt: StoredDate;
}

interface IHeldGrant {
	id: string;
	roleId: string;
	permission: string;
	enabled: boolean | number;
	createdByUserId: string | null;
	updatedByUserId: string | null;
	createdAt: StoredDate;
	deletedAt: string | Date | null;
}

interface IMissingGrant {
	tenantId: string;
	roleId: string;
	permission: string;
}

const SQL_TRUE: Readonly<Record<MigrationDialect, string>> = { postgres: 'true', mysql: '1', sqlite: '1' };
const SQL_FALSE: Readonly<Record<MigrationDialect, string>> = { postgres: 'false', mysql: '0', sqlite: '0' };

/** Rows per insert, well inside the strictest driver's limit on bound parameters (999 on older SQLite builds). */
const ROWS_PER_INSERT = 200;

/** The roles a tenant is provisioned with: the seed and sign-up give a plugin's `defaultFor` to these roles only. */
const PROVISIONED_ROLE_NAMES: ReadonlySet<string> = new Set<string>(DEFAULT_ROLE_PERMISSIONS.map(({ role }) => role));

/** The platform's own permissions: signing a tenant up and the permission reload write a row of each for every role. */
const PLATFORM_PERMISSIONS: ReadonlySet<string> = new Set<string>(Object.values(PermissionsEnum));

/**
 * How far apart a role and a row can be created and still be one sign-up. Onboarding creates a tenant's roles and then,
 * in the same command, every role's rows in one save (`TenantRoleBulkCreateHandler`): seconds apart, on one clock (the
 * database's under TypeORM, the server's under MikroORM). The creator can write a row only once onboarding has
 * finished and linked them to the tenant.
 */
const WRITTEN_WITH_ROLE_MS = 60_000;

/**
 * The grants the contributions' `defaultFor` names, by role: what a tenant provisioned from now on receives. A role
 * name the platform does not provision is left out, as provisioning leaves it out: a role a tenant created under that
 * name is not the one the declaration means.
 *
 * @param contributions The permission contributions of a plugin.
 * @returns The permission values each role name receives, in the contributions' order.
 */
export function roleGrantsOf(contributions: readonly PluginPermissionContribution[]): RoleGrants {
	const grants: Record<string, string[]> = {};
	for (const contribution of contributions) {
		for (const role of contribution.defaultFor ?? []) {
			if (!PROVISIONED_ROLE_NAMES.has(role)) {
				continue;
			}
			const held = grants[role] ?? [];
			grants[role] = [...held, contribution.value];
		}
	}
	return grants;
}

/**
 * Gives the named roles of every tenant their permissions: the step a plugin permission's `defaultFor` needs on an
 * existing installation, since the permission reload adds the platform's own permissions only.
 *
 * A role without a row for a grant gets one, switched on. A row that exists is left as its tenant left it, unless the
 * platform's provisioning wrote it switched off and nobody changed it since (see {@link isUnchangedProvisionedOff}).
 * Running it again changes nothing.
 *
 * @param queryRunner The migration's query runner.
 * @param grants The permissions each role name receives.
 */
export async function grantRolePermissions(queryRunner: QueryRunner, grants: RoleGrants): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const roleNames = Object.keys(grants);
	const permissions = [...new Set(Object.values(grants).flat())];
	if (permissions.length === 0) {
		return;
	}
	const roles = await liveTenantRoles(queryRunner, dialect, roleNames);
	if (roles.length === 0) {
		return;
	}
	const held = await heldGrants(queryRunner, dialect, permissions);
	const missing: IMissingGrant[] = [];
	for (const role of roles) {
		for (const permission of grants[role.name] ?? []) {
			const grant = held.get(grantKey(role.id, permission));
			if (!grant) {
				missing.push({ tenantId: role.tenantId, roleId: role.id, permission });
				continue;
			}
			if (isUnchangedProvisionedOff(role, grant)) {
				await switchOn(queryRunner, dialect, grant);
			}
		}
	}
	await insertGrants(queryRunner, dialect, missing);
}

/**
 * The grant step of a plugin's permissions: gives the roles of every existing tenant what the contributions'
 * `defaultFor` gives a tenant provisioned from now on ({@link roleGrantsOf}), through {@link grantRolePermissions}.
 * The grants are read from the contributions when the step runs, so they cannot drift from the catalogue.
 *
 * Two processes starting together run it one after the other: under the set's advisory lock on PostgreSQL, under the
 * database's named lock on MySQL.
 *
 * @param queryRunner The migration's query runner.
 * @param lockKey The lock of the plugin's migration set, for example `gauzy-tax:migrations`.
 * @param contributions The permission contributions of the plugin.
 */
export async function grantDefaultRolePermissions(
	queryRunner: QueryRunner,
	lockKey: string,
	contributions: readonly PluginPermissionContribution[]
): Promise<void> {
	const grants = roleGrantsOf(contributions);
	await lockMigrations(queryRunner, lockKey);
	await withDatabaseScopedMysqlLock(queryRunner, lockKey, () => grantRolePermissions(queryRunner, grants));
}

/** One row of the platform's feature catalogue (the `feature` table), as a plugin ships it. */
export interface MigrationFeatureRow {
	readonly name: string;
	readonly code: string;
	readonly description: string;
	readonly image: string | null;
	readonly link: string;
	readonly status: string;
	readonly icon: string;
}

/** A live tenant that has no live tenant-wide toggle for a feature. */
interface IUndecidedFeature {
	tenantId: string;
	featureId: string;
}

/** The columns of a catalogue row, in the order an insert states them after its id. */
const FEATURE_ROW_COLUMNS: ReadonlyArray<keyof MigrationFeatureRow> = [
	'name',
	'code',
	'description',
	'image',
	'link',
	'status',
	'icon'
];

/**
 * The catalogue step of a plugin whose features are off by default. A fresh installation gets their rows from the
 * platform's feature seed, but an installation that ran that seed before the plugin existed has no row to switch on
 * in Settings > Features: this step writes the missing ones.
 *
 * Settings > Features shows a feature without a toggle as on while the feature guard reads it as off, so each live
 * tenant without a live tenant-wide toggle of one of the features gets one, switched off. A row and a toggle that
 * exist stay as they are, and running the step again changes nothing.
 *
 * Two processes starting together run it one after the other: under the set's advisory lock on PostgreSQL, under the
 * database's named lock on MySQL.
 *
 * @param queryRunner The migration's query runner.
 * @param lockKey The lock of the plugin's migration set, for example `gauzy-tax:migrations`.
 * @param features The catalogue rows of the plugin's features.
 */
export async function seedDefaultOffFeatures(
	queryRunner: QueryRunner,
	lockKey: string,
	features: readonly MigrationFeatureRow[]
): Promise<void> {
	if (features.length === 0) {
		return;
	}
	const dialect = migrationDialect(queryRunner);
	await lockMigrations(queryRunner, lockKey);
	await withDatabaseScopedMysqlLock(queryRunner, lockKey, async () => {
		await insertMissingFeatures(queryRunner, dialect, features);
		const undecided = await undecidedFeatures(queryRunner, dialect, features);
		await switchFeaturesOff(queryRunner, dialect, undecided);
	});
}

/** Writes each feature whose code the catalogue does not hold. */
async function insertMissingFeatures(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	features: readonly MigrationFeatureRow[]
): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = ['id', ...FEATURE_ROW_COLUMNS];
	for (const feature of features) {
		const found: unknown[] = await queryRunner.query(
			`SELECT ${q('id')} FROM ${q('feature')} WHERE ${q('code')} = ${parameterFor(dialect, 1)}`,
			[feature.code]
		);
		if (found.length > 0) {
			continue;
		}
		await queryRunner.query(
			`INSERT INTO ${q('feature')} (${columns.map(q).join(', ')}) VALUES (${parameterListFor(dialect, columns.length)})`,
			[randomUUID(), ...FEATURE_ROW_COLUMNS.map((column) => feature[column])]
		);
	}
}

/** Each pair of a live tenant and one of the features without a live tenant-wide toggle. */
async function undecidedFeatures(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	features: readonly MigrationFeatureRow[]
): Promise<IUndecidedFeature[]> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const codes = features.map(({ code }) => code);
	const sameTenant = `${q('fo')}.${q('tenantId')} = ${q('t')}.${q('id')}`;
	const sameFeature = `${q('fo')}.${q('featureId')} = ${q('f')}.${q('id')}`;
	const tenantWide = `${q('fo')}.${q('organizationId')} IS NULL`;
	const liveToggle = `${q('fo')}.${q('deletedAt')} IS NULL`;
	const toggle = `SELECT 1 FROM ${q('feature_organization')} ${q('fo')} WHERE ${sameTenant} AND ${sameFeature} AND ${tenantWide} AND ${liveToggle}`;
	const pair = `${q('t')}.${q('id')} AS ${q('tenantId')}, ${q('f')}.${q('id')} AS ${q('featureId')}`;
	const pairs = `${q('tenant')} ${q('t')} CROSS JOIN ${q('feature')} ${q('f')}`;
	const liveTenant = `${q('t')}.${q('deletedAt')} IS NULL`;
	const named = `${q('f')}.${q('code')} IN (${parameterListFor(dialect, codes.length)})`;
	return queryRunner.query(
		`SELECT ${pair} FROM ${pairs} WHERE ${liveTenant} AND ${named} AND NOT EXISTS (${toggle})`,
		codes
	);
}

/** Inserts a tenant-wide toggle, switched off, for each pair, several rows per statement. */
async function switchFeaturesOff(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	undecided: readonly IUndecidedFeature[]
): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = ['id', 'tenantId', 'featureId', 'isEnabled'].map(q).join(', ');
	for (let start = 0; start < undecided.length; start += ROWS_PER_INSERT) {
		const rows: string[] = [];
		const parameters: string[] = [];
		for (const { tenantId, featureId } of undecided.slice(start, start + ROWS_PER_INSERT)) {
			rows.push(`(${parameterListFor(dialect, 3, parameters.length + 1)}, ${SQL_FALSE[dialect]})`);
			parameters.push(randomUUID(), tenantId, featureId);
		}
		await queryRunner.query(
			`INSERT INTO ${q('feature_organization')} (${columns}) VALUES ${rows.join(', ')}`,
			parameters
		);
	}
}

function grantKey(roleId: string, permission: string): string {
	return `${roleId}|${permission}`;
}

/** The positional parameter at `position` (from 1), as the dialect writes it. */
function parameterFor(dialect: MigrationDialect, position: number): string {
	if (dialect === 'postgres') {
		return `$${position}`;
	}
	return '?';
}

/** The positional parameters from `start` (from 1), one per value, joined by commas. */
function parameterListFor(dialect: MigrationDialect, count: number, start = 1): string {
	return Array.from({ length: count }, (_value, index) => parameterFor(dialect, start + index)).join(', ');
}

/** The live roles of a tenant with one of the names. */
async function liveTenantRoles(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	names: readonly string[]
): Promise<ITenantRole[]> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const ofTenant = `${q('tenantId')} IS NOT NULL`;
	const live = `${q('deletedAt')} IS NULL`;
	const named = `${q('name')} IN (${parameterListFor(dialect, names.length)})`;
	return queryRunner.query(
		`SELECT ${q('id')}, ${q('tenantId')}, ${q('name')}, ${q('createdAt')} FROM ${q('role')} WHERE ${ofTenant} AND ${live} AND ${named}`,
		[...names]
	);
}

/** Every row of the permissions, soft-deleted ones included, by role and permission. */
async function heldGrants(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	permissions: readonly string[]
): Promise<Map<string, IHeldGrant>> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = [
		'id',
		'roleId',
		'permission',
		'enabled',
		'createdByUserId',
		'updatedByUserId',
		'createdAt',
		'deletedAt'
	];
	const rows: IHeldGrant[] = await queryRunner.query(
		`SELECT ${columns.map(q).join(', ')} FROM ${q('role_permission')} WHERE ${q('permission')} IN (${parameterListFor(dialect, permissions.length)})`,
		[...permissions]
	);
	return new Map(rows.map((row) => [grantKey(row.roleId, row.permission), row]));
}

/**
 * Whether the platform's provisioning writes this grant switched off: one of the platform's own permissions that the
 * role's defaults leave out. Signing a tenant up, the seed and the permission reload write that row for every role of
 * a tenant, so a person deciding the grant changes the row. A permission only a plugin declares gets a row from none
 * of them for a role its `defaultFor` names, so a switched-off row of it is a person's decision.
 */
function isProvisionedOff(roleName: string, permission: string): boolean {
	const isPlatformPermission = PLATFORM_PERMISSIONS.has(permission);
	const defaults = DEFAULT_ROLE_PERMISSIONS.find(({ role }) => role === roleName);
	const isDefaultOn = (defaults?.defaultEnabledPermissions ?? []).some((enabled) => enabled === permission);
	return isPlatformPermission && !isDefaultOn;
}

/**
 * Whether the grant may still be as provisioning wrote it, switched off ({@link isProvisionedOff}): written by the
 * platform ({@link isWrittenAutomatically}), not changed under a user's name, not deleted. {@link switchOn} proves from
 * the row's timestamps that nobody changed it.
 */
function isUnchangedProvisionedOff(role: ITenantRole, grant: IHeldGrant): boolean {
	const isOff = Number(grant.enabled) === 0;
	const isUnchanged = !grant.updatedByUserId;
	const isLive = !grant.deletedAt;
	const isProvisioned = isProvisionedOff(role.name, grant.permission);
	const isAutomatic = isWrittenAutomatically(role, grant);
	return isOff && isUnchanged && isLive && isProvisioned && isAutomatic;
}

/**
 * Whether the platform wrote the row rather than a person: the permission reload writes it with no author
 * (`RolePermissionUtils.migrateRolePermissions`), signing a tenant up writes it with its role under the creator's name
 * ({@link WRITTEN_WITH_ROLE_MS}). A row an administrator deletes and creates again through the permission routes
 * carries their name and comes well after the role.
 */
function isWrittenAutomatically(role: ITenantRole, grant: IHeldGrant): boolean {
	const hasNoAuthor = !grant.createdByUserId;
	const isReloadRow = hasNoAuthor && recordsAuthors();
	const sinceRole = millisecondsOf(grant.createdAt) - millisecondsOf(role.createdAt);
	const isWrittenWithRole = Math.abs(sinceRole) <= WRITTEN_WITH_ROLE_MS;
	return isReloadRow || isWrittenWithRole;
}

/**
 * Whether a row with no author was written by no user. Under MikroORM no create records its author: `createdByUserId`
 * is the `persist: false` mirror of `createdByUser`, which neither the permission routes nor sign-up state.
 */
function recordsAuthors(): boolean {
	return process.env.DB_ORM !== 'mikro-orm';
}

/** A stored date as epoch milliseconds. Text that names no offset is UTC, as SQLite stores it; unreadable is NaN. */
function millisecondsOf(value: StoredDate): number {
	if (value instanceof Date) {
		return value.getTime();
	}
	const text = String(value);
	if (/^\d+$/.test(text)) {
		return Number(text);
	}
	const isoText = text.replace(' ', 'T');
	const namesOffset = /(Z|[+-]\d{2}:?\d{2})$/.test(isoText);
	if (namesOffset) {
		return Date.parse(isoText);
	}
	return Date.parse(`${isoText}Z`);
}

/**
 * Switches the grant on only while nobody has changed it since it was written, restated in the statement: an
 * administrator may decide it between this step's read and its write, and the permission routes take no migration
 * lock. A change through those routes moves `updatedAt` past `createdAt`, and deleting the account that made it
 * clears the user columns but never moves `updatedAt` back, so the decision outlives its author.
 */
async function switchOn(queryRunner: QueryRunner, dialect: MigrationDialect, grant: IHeldGrant): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const sameRow = `${q('id')} = ${parameterFor(dialect, 1)}`;
	const stillOff = `${q('enabled')} = ${SQL_FALSE[dialect]}`;
	const neverChanged = `${q('updatedByUserId')} IS NULL AND ${q('updatedAt')} = ${q('createdAt')}`;
	const stillLive = `${q('deletedAt')} IS NULL`;
	await queryRunner.query(
		`UPDATE ${q('role_permission')} SET ${q('enabled')} = ${SQL_TRUE[dialect]} WHERE ${sameRow} AND ${stillOff} AND ${neverChanged} AND ${stillLive}`,
		[grant.id]
	);
}

/** Inserts the grants, switched on, several rows per statement: an installation holds thousands of tenants. */
async function insertGrants(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	grants: readonly IMissingGrant[]
): Promise<void> {
	for (let start = 0; start < grants.length; start += ROWS_PER_INSERT) {
		const chunk = grants.slice(start, start + ROWS_PER_INSERT);
		await insertGrantChunk(queryRunner, dialect, chunk);
	}
}

async function insertGrantChunk(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	grants: readonly IMissingGrant[]
): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const columns = ['id', 'tenantId', 'roleId', 'permission', 'enabled'].map(q).join(', ');
	const rows: string[] = [];
	const parameters: string[] = [];
	for (const grant of grants) {
		const first = parameters.length + 1;
		rows.push(`(${parameterListFor(dialect, 4, first)}, ${SQL_TRUE[dialect]})`);
		parameters.push(randomUUID(), grant.tenantId, grant.roleId, grant.permission);
	}
	const skipWrittenMeanwhile = skipGrantWrittenMeanwhile(dialect);
	await queryRunner.query(
		`INSERT INTO ${q('role_permission')} (${columns}) VALUES ${rows.join(', ')} ${skipWrittenMeanwhile}`,
		parameters
	);
}

/**
 * Skips a grant another process wrote after this step read the grants: an administrator through the permission
 * routes, which take no migration lock. Only a duplicate of `IDX_role_permission_unique` (tenant, role, permission) is
 * skipped, and the row already there is left exactly as it is. MySQL cannot name the index: its update that sets the
 * id to itself changes nothing, and the only other unique key is the random id.
 */
function skipGrantWrittenMeanwhile(dialect: MigrationDialect): string {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	if (dialect === 'mysql') {
		return `ON DUPLICATE KEY UPDATE ${q('id')} = ${q('id')}`;
	}
	const grantColumns = ['tenantId', 'roleId', 'permission'].map(q).join(', ');
	return `ON CONFLICT (${grantColumns}) DO NOTHING`;
}
