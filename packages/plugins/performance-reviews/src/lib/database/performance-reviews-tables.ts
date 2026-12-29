import { QueryRunner } from 'typeorm';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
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
export const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text', sqlite: 'text' };
/** The type the platform's date columns have beside `createdAt` and `updatedAt`. */
export const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime', sqlite: 'datetime' };
/** The type `@JsonColumn` maps on each database. */
export const JSON_DATA: MigrationColumnType = { postgres: 'jsonb', mysql: 'json', sqlite: 'text' };

export function varchar(length: number): MigrationColumnType {
	return {
		postgres: `character varying(${length})`,
		mysql: `varchar(${length})`,
		sqlite: `varchar(${length})`
	};
}

export function decimal(precision: number, scale: number): MigrationColumnType {
	return {
		postgres: `numeric(${precision},${scale})`,
		mysql: `decimal(${precision},${scale})`,
		sqlite: `numeric(${precision},${scale})`
	};
}

export const FALSE_DEFAULT: MigrationColumnType = { postgres: 'false', mysql: '0', sqlite: '(0)' };

export function numberDefault(value: number): MigrationColumnType {
	return { postgres: `${value}`, mysql: `${value}`, sqlite: `(${value})` };
}

/** @param value A value of an enum; it is written into the statement as it is. */
export function enumDefault(value: string): MigrationColumnType {
	return { postgres: `'${value}'`, mysql: `'${value}'`, sqlite: `('${value}')` };
}

/** One column of a table of the plugin, after the columns of the base entity. */
export interface IPerformanceTableColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly nullable?: boolean;
	readonly default?: MigrationColumnType;
}

/** A rule unique among the rows that are not deleted. */
export interface IPerformanceLiveUnique {
	readonly name: string;
	readonly columns: readonly string[];
	/** The columns whose null leaves the row out of the rule, a metric bound to an indicator for example. */
	readonly exemptWhenNull?: readonly string[];
}

/** At most one default among the rows that are not deleted; the table has an `isDefault` column. */
export interface IPerformanceLiveDefault {
	readonly name: string;
	readonly columns: readonly string[];
}

/** A table of the plugin; every one extends the tenant and organization base entity. */
export interface IPerformanceTableSpec {
	readonly name: string;
	readonly columns: readonly IPerformanceTableColumn[];
	readonly indexes?: readonly MigrationIndexSpec[];
	readonly liveUniques?: readonly IPerformanceLiveUnique[];
	readonly liveDefault?: IPerformanceLiveDefault;
	readonly foreignKeys?: readonly MigrationForeignKeySpec[];
}

/**
 * MySQL has no partial index: a row that is not deleted takes the shared key `'0'` and competes in the unique rule,
 * a deleted one takes its own id and never collides. The same column as the platform's other tables; the entities
 * declare it through `@MigrationKeyColumns(DELETED_KEY)`.
 */
const MYSQL_DELETED_KEY = "`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED";

/** The default that is not deleted takes `1`, every other row null, which MySQL's unique index never compares. */
const MYSQL_DEFAULT_KEY =
	'`isDefaultKey` tinyint GENERATED ALWAYS AS (IF(`isDefault` = 1 AND `deletedAt` IS NULL, 1, NULL)) STORED';

function nullability(dialect: MigrationDialect, column: IPerformanceTableColumn): string {
	if (column.nullable !== true) {
		return ' NOT NULL';
	}
	return dialect === 'mysql' ? ' NULL' : '';
}

function columnDefinition(dialect: MigrationDialect, column: IPerformanceTableColumn): string {
	const name = quoteIdentifierFor(dialect, column.name);
	const defaultClause = column.default ? ` DEFAULT ${column.default[dialect]}` : '';
	return `${name} ${column.type[dialect]}${nullability(dialect, column)}${defaultClause}`;
}

/** The generated columns the unique rules need on MySQL. */
function mysqlKeyColumns(table: IPerformanceTableSpec): string[] {
	const keys: string[] = [];
	if ((table.liveUniques ?? []).length > 0) {
		keys.push(MYSQL_DELETED_KEY);
	}
	if (table.liveDefault) {
		keys.push(MYSQL_DEFAULT_KEY);
	}
	return keys;
}

function ownColumns(dialect: MigrationDialect, table: IPerformanceTableSpec): string[] {
	const columns = table.columns.map((column) => columnDefinition(dialect, column));
	return dialect === 'mysql' ? [...columns, ...mysqlKeyColumns(table)] : columns;
}

/** The tenant and organization keys of the table, then its own. */
function foreignKeysOf(table: IPerformanceTableSpec): MigrationForeignKeySpec[] {
	return [...tenantOrganizationForeignKeys(table.name), ...(table.foreignKeys ?? [])];
}

/** The `CREATE TABLE` of the dialect; SQLite declares every foreign key there, the only place it takes one. */
export function createTableStatement(dialect: MigrationDialect, table: IPerformanceTableSpec): string {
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

function livePredicate(unique: IPerformanceLiveUnique): string {
	const notNull = (unique.exemptWhenNull ?? []).map((column) => `"${column}" IS NOT NULL`);
	return ['"deletedAt" IS NULL', ...notNull].join(' AND ');
}

/**
 * The live rule as an index of the dialect. On MySQL the generated `deletedKey` joins the tuple, and a null in an
 * exempt column leaves the row out on its own: MySQL's unique index never compares a null.
 */
function liveUniqueIndex(dialect: MigrationDialect, unique: IPerformanceLiveUnique): MigrationIndexSpec {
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

const LIVE_DEFAULT = '"isDefault" = true AND "deletedAt" IS NULL';

function liveDefaultIndex(dialect: MigrationDialect, rule: IPerformanceLiveDefault): MigrationIndexSpec {
	if (dialect === 'mysql') {
		return { name: rule.name, columns: [...rule.columns, 'isDefaultKey'], unique: true };
	}
	return {
		name: rule.name,
		columns: rule.columns,
		unique: true,
		where: { postgres: LIVE_DEFAULT, sqlite: LIVE_DEFAULT }
	};
}

/** Every index of the table on the dialect: the base entity's, the table's own, then its live rules. */
export function tableIndexes(dialect: MigrationDialect, table: IPerformanceTableSpec): MigrationIndexSpec[] {
	const live = (table.liveUniques ?? []).map((unique) => liveUniqueIndex(dialect, unique));
	const liveDefault = table.liveDefault ? [liveDefaultIndex(dialect, table.liveDefault)] : [];
	return [...tenantOrganizationBaseIndexes(table.name), ...(table.indexes ?? []), ...live, ...liveDefault];
}

/**
 * Creates the table unless it exists, then each index and foreign key it lacks, so running it again issues no DDL
 * and completes a run MySQL stopped half way (its DDL is not transactional).
 */
async function createTableIfMissing(queryRunner: QueryRunner, table: IPerformanceTableSpec): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const exists = await queryRunner.hasTable(table.name);
	if (!exists) {
		await queryRunner.query(createTableStatement(dialect, table));
	}
	for (const index of tableIndexes(dialect, table)) {
		await createIndexIfMissing(queryRunner, table.name, index);
	}
	for (const foreignKey of foreignKeysOf(table)) {
		await addForeignKeyIfMissing(queryRunner, table.name, foreignKey);
	}
}

/** Creates the tables in order: a table comes after the tables its foreign keys name. */
export async function createTablesIfMissing(
	queryRunner: QueryRunner,
	tables: readonly IPerformanceTableSpec[]
): Promise<void> {
	for (const table of tables) {
		await createTableIfMissing(queryRunner, table);
	}
}

/** Drops the tables, the ones that name the others first; their indexes and foreign keys go with them. */
export async function dropTables(queryRunner: QueryRunner, tables: readonly IPerformanceTableSpec[]): Promise<void> {
	const dependentFirst = [...tables].reverse();
	for (const table of dependentFirst) {
		await dropTableIfExists(queryRunner, table.name);
	}
}
