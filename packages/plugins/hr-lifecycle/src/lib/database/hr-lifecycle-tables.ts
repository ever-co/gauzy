import { QueryRunner } from 'typeorm';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	hasIndex,
	MigrationColumnType,
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	migrationDialect,
	quoteIdentifierFor,
	sqliteForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

export const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36)', sqlite: 'varchar' };
export const INTEGER: MigrationColumnType = { postgres: 'integer', mysql: 'int', sqlite: 'integer' };
export const BOOLEAN: MigrationColumnType = { postgres: 'boolean', mysql: 'tinyint', sqlite: 'boolean' };
export const DATE: MigrationColumnType = { postgres: 'date', mysql: 'date', sqlite: 'date' };
/** The type `@JsonColumn` maps on each database. */
export const JSON_DATA: MigrationColumnType = { postgres: 'jsonb', mysql: 'json', sqlite: 'text' };

export function varchar(length: number): MigrationColumnType {
	return {
		postgres: `character varying(${length})`,
		mysql: `varchar(${length})`,
		sqlite: `varchar(${length})`
	};
}

export const FALSE_DEFAULT: MigrationColumnType = { postgres: 'false', mysql: '0', sqlite: '(0)' };

export function numberDefault(value: number): MigrationColumnType {
	return { postgres: `${value}`, mysql: `${value}`, sqlite: `(${value})` };
}

/** One column of a table of the plugin, after the columns of the base entity. */
export interface IHrTableColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly nullable?: boolean;
	readonly default?: MigrationColumnType;
}

export interface IHrTableIndex extends MigrationIndexSpec {
	/**
	 * How many characters of its single column the index keeps on MySQL, whose index keys hold 3072 bytes: 768
	 * characters of a `utf8mb4` column. The other dialects index the whole value.
	 */
	readonly mysqlPrefixLength?: number;
}

/** A rule unique among the rows that are not deleted. */
export interface IHrLiveUnique {
	readonly name: string;
	readonly columns: readonly string[];
	/** The columns whose null leaves the row out of the rule, a branch without a code for example. */
	readonly exemptWhenNull?: readonly string[];
}

/** A table of the plugin; every one extends the tenant and organization base entity. */
export interface IHrTableSpec {
	readonly name: string;
	readonly columns: readonly IHrTableColumn[];
	readonly indexes?: readonly IHrTableIndex[];
	readonly liveUniques?: readonly IHrLiveUnique[];
	readonly foreignKeys?: readonly MigrationForeignKeySpec[];
}

/**
 * MySQL has no partial index: a row that is not deleted takes the shared key `'0'` and competes in the unique rule,
 * a deleted one takes its own id and never collides. The same column as the platform's other tables; the entities
 * declare it through `@MigrationKeyColumns(DELETED_KEY)`.
 */
const MYSQL_DELETED_KEY = "`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED";

function nullability(dialect: MigrationDialect, column: IHrTableColumn): string {
	if (column.nullable !== true) {
		return ' NOT NULL';
	}
	return dialect === 'mysql' ? ' NULL' : '';
}

function columnDefinition(dialect: MigrationDialect, column: IHrTableColumn): string {
	const name = quoteIdentifierFor(dialect, column.name);
	const defaultClause = column.default ? ` DEFAULT ${column.default[dialect]}` : '';
	return `${name} ${column.type[dialect]}${nullability(dialect, column)}${defaultClause}`;
}

function ownColumns(dialect: MigrationDialect, table: IHrTableSpec): string[] {
	const columns = table.columns.map((column) => columnDefinition(dialect, column));
	const needsDeletedKey = dialect === 'mysql' && (table.liveUniques ?? []).length > 0;
	return needsDeletedKey ? [...columns, MYSQL_DELETED_KEY] : columns;
}

/** The tenant and organization keys of the table, then its own. */
function foreignKeysOf(table: IHrTableSpec): MigrationForeignKeySpec[] {
	return [...tenantOrganizationForeignKeys(table.name), ...(table.foreignKeys ?? [])];
}

/** The `CREATE TABLE` of the dialect; SQLite declares every foreign key there, the only place it takes one. */
export function createTableStatement(dialect: MigrationDialect, table: IHrTableSpec): string {
	const name = quoteIdentifierFor(dialect, table.name);
	const columns = [tenantOrganizationBaseColumns(dialect), ...ownColumns(dialect, table)].join(', ');
	if (dialect === 'postgres') {
		const primaryKey = quoteIdentifierFor(dialect, `PK_${table.name}_id`);
		return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, CONSTRAINT ${primaryKey} PRIMARY KEY ("id"))`;
	}
	if (dialect === 'mysql') {
		return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`;
	}
	return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, ${sqliteForeignKeys(foreignKeysOf(table))})`;
}

function livePredicate(unique: IHrLiveUnique): string {
	const notNull = (unique.exemptWhenNull ?? []).map((column) => `"${column}" IS NOT NULL`);
	return ['"deletedAt" IS NULL', ...notNull].join(' AND ');
}

/**
 * The live rule as an index of the dialect. On MySQL the generated `deletedKey` joins the tuple, and a null in an
 * exempt column leaves the row out on its own: MySQL's unique index never compares a null.
 */
function liveUniqueIndex(dialect: MigrationDialect, unique: IHrLiveUnique): IHrTableIndex {
	if (dialect === 'mysql') {
		return { name: unique.name, columns: [...unique.columns, 'deletedKey'], unique: true };
	}
	const predicate = livePredicate(unique);
	return {
		name: unique.name,
		columns: unique.columns,
		unique: true,
		where: { postgres: predicate, sqlite: predicate }
	};
}

/** Every index of the table on the dialect: the base entity's, the table's own, then its live unique rules. */
export function tableIndexes(dialect: MigrationDialect, table: IHrTableSpec): IHrTableIndex[] {
	const live = (table.liveUniques ?? []).map((unique) => liveUniqueIndex(dialect, unique));
	return [...tenantOrganizationBaseIndexes(table.name), ...(table.indexes ?? []), ...live];
}

/** The core helper indexes whole columns; an index over a prefix is written here, for MySQL only. */
async function createHrIndexIfMissing(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	table: string,
	index: IHrTableIndex
): Promise<void> {
	const isPrefixIndex = dialect === 'mysql' && index.mysqlPrefixLength !== undefined;
	if (!isPrefixIndex) {
		await createIndexIfMissing(queryRunner, table, index);
		return;
	}
	if (await hasIndex(queryRunner, table, index.name)) {
		return;
	}
	const [column] = index.columns;
	const name = quoteIdentifierFor(dialect, index.name);
	const tableName = quoteIdentifierFor(dialect, table);
	const columnName = quoteIdentifierFor(dialect, column);
	await queryRunner.query(`CREATE INDEX ${name} ON ${tableName} (${columnName}(${index.mysqlPrefixLength}))`);
}

/**
 * Creates the table unless it exists, then each index and foreign key it lacks, so running it again issues no DDL
 * and completes a run MySQL stopped half way (its DDL is not transactional).
 */
async function createTableIfMissing(queryRunner: QueryRunner, table: IHrTableSpec): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const exists = await queryRunner.hasTable(table.name);
	if (!exists) {
		await queryRunner.query(createTableStatement(dialect, table));
	}
	for (const index of tableIndexes(dialect, table)) {
		await createHrIndexIfMissing(queryRunner, dialect, table.name, index);
	}
	for (const foreignKey of foreignKeysOf(table)) {
		await addForeignKeyIfMissing(queryRunner, table.name, foreignKey);
	}
}

/** Creates the tables in order: a table comes after the tables its foreign keys name. */
export async function createTablesIfMissing(queryRunner: QueryRunner, tables: readonly IHrTableSpec[]): Promise<void> {
	for (const table of tables) {
		await createTableIfMissing(queryRunner, table);
	}
}

/** Drops the tables, the ones that name the others first; their indexes and foreign keys go with them. */
export async function dropTables(queryRunner: QueryRunner, tables: readonly IHrTableSpec[]): Promise<void> {
	const dependentFirst = [...tables].reverse();
	for (const table of dependentFirst) {
		await dropTableIfExists(queryRunner, table.name);
	}
}
