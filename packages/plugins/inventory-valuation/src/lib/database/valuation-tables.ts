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
export const BIGINT: MigrationColumnType = { postgres: 'bigint', mysql: 'bigint', sqlite: 'bigint' };
export const BOOLEAN: MigrationColumnType = { postgres: 'boolean', mysql: 'tinyint', sqlite: 'boolean' };
export const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text', sqlite: 'text' };
export const DATE: MigrationColumnType = { postgres: 'date', mysql: 'date', sqlite: 'date' };
/** Layers of one key are ordered by their business time, so MySQL keeps the fraction of a second too. */
export const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime(6)', sqlite: 'datetime' };
/** JSON as text, one code path for every dialect and both ORMs; MySQL's `text` would stop at 64 KB. */
export const JSON_TEXT: MigrationColumnType = { postgres: 'text', mysql: 'longtext', sqlite: 'text' };

export function varchar(length: number): MigrationColumnType {
	return {
		postgres: `character varying(${length})`,
		mysql: `varchar(${length})`,
		sqlite: `varchar(${length})`
	};
}

function decimal(precision: number, scale: number): MigrationColumnType {
	return {
		postgres: `numeric(${precision},${scale})`,
		mysql: `decimal(${precision},${scale})`,
		sqlite: `numeric(${precision},${scale})`
	};
}

/** Quantities, unit costs and values. */
export const AMOUNT = decimal(20, 6);
/** Exchange rates. */
export const RATE = decimal(20, 10);

/** One column of a valuation table, after the columns of the base entity. */
export interface IValuationColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly nullable?: boolean;
	/** The value a row takes when none is written. */
	readonly default?: string | number | boolean;
}

/** A generated column MySQL holds a partial unique rule with; no entity maps it. */
export interface IValuationKeyColumn {
	readonly name: string;
	/** Shared by the rows the rule holds for; null or the row's own id on the others, so they never collide. */
	readonly expression: string;
}

/** A rule unique among some rows only. */
export interface IValuationPartialUnique {
	readonly name: string;
	readonly columns: readonly string[];
	/** The rows the rule holds for, as PostgreSQL and SQLite read it. */
	readonly where: string;
	/** The same rows on MySQL, which has no partial index. */
	readonly mysqlKey: IValuationKeyColumn;
}

/** A table of the plugin; every one extends the tenant and organization base entity. */
export interface IValuationTable {
	readonly name: string;
	readonly columns: readonly IValuationColumn[];
	readonly indexes?: readonly MigrationIndexSpec[];
	readonly partialUniques?: readonly IValuationPartialUnique[];
	readonly foreignKeys?: readonly MigrationForeignKeySpec[];
}

const LIVE_ROW = '"deletedAt" IS NULL';

const DELETED_KEY: IValuationKeyColumn = {
	name: 'deletedKey',
	expression: "IF(`deletedAt` IS NULL, '0', `id`)"
};

/** A rule unique among the rows that are not deleted. */
export function liveUnique(name: string, columns: readonly string[]): IValuationPartialUnique {
	return { name, columns, where: LIVE_ROW, mysqlKey: DELETED_KEY };
}

/** A default as each dialect writes it in `CREATE TABLE`: SQLite wraps the literal in parentheses. */
function defaultClause(dialect: MigrationDialect, column: IValuationColumn): string {
	if (column.default === undefined) {
		return '';
	}
	const literal = defaultLiteral(dialect, column.default);
	if (dialect === 'sqlite') {
		return ` DEFAULT (${literal})`;
	}
	return ` DEFAULT ${literal}`;
}

function defaultLiteral(dialect: MigrationDialect, value: string | number | boolean): string {
	if (typeof value === 'string') {
		return `'${value}'`;
	}
	if (typeof value === 'number' || dialect === 'postgres') {
		return String(value);
	}
	return String(Number(value));
}

function nullability(dialect: MigrationDialect, column: IValuationColumn): string {
	if (column.nullable !== true) {
		return ' NOT NULL';
	}
	if (dialect === 'mysql') {
		return ' NULL';
	}
	return '';
}

function columnDefinition(dialect: MigrationDialect, column: IValuationColumn): string {
	const name = quoteIdentifierFor(dialect, column.name);
	return `${name} ${column.type[dialect]}${nullability(dialect, column)}${defaultClause(dialect, column)}`;
}

/** Each key column of the table's partial rules once, though several rules may share one. */
function mysqlKeyColumns(table: IValuationTable): string[] {
	const keys = new Map((table.partialUniques ?? []).map((unique) => [unique.mysqlKey.name, unique.mysqlKey]));
	return [...keys.values()].map(
		(key) => `${quoteIdentifierFor('mysql', key.name)} varchar(36) GENERATED ALWAYS AS (${key.expression}) STORED`
	);
}

function ownColumns(dialect: MigrationDialect, table: IValuationTable): string[] {
	const columns = table.columns.map((column) => columnDefinition(dialect, column));
	if (dialect === 'mysql') {
		return [...columns, ...mysqlKeyColumns(table)];
	}
	return columns;
}

function foreignKeysOf(table: IValuationTable): MigrationForeignKeySpec[] {
	return [...tenantOrganizationForeignKeys(table.name), ...(table.foreignKeys ?? [])];
}

/** The `CREATE TABLE` of the dialect; SQLite declares every foreign key there, the only place it takes one. */
export function createTableStatement(dialect: MigrationDialect, table: IValuationTable): string {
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

function partialUniqueIndex(dialect: MigrationDialect, unique: IValuationPartialUnique): MigrationIndexSpec {
	if (dialect === 'mysql') {
		return { name: unique.name, columns: [...unique.columns, unique.mysqlKey.name], unique: true };
	}
	const where = { postgres: unique.where, sqlite: unique.where };
	return { name: unique.name, columns: unique.columns, unique: true, where };
}

/** The table's own indexes on the dialect, then its partial unique rules; the base entity's are not among them. */
export function ownIndexes(dialect: MigrationDialect, table: IValuationTable): MigrationIndexSpec[] {
	const partial = (table.partialUniques ?? []).map((unique) => partialUniqueIndex(dialect, unique));
	return [...(table.indexes ?? []), ...partial];
}

/**
 * Creates the table unless it exists, then each index and foreign key it lacks, so running it again issues no DDL
 * and completes a run MySQL stopped half way (its DDL is not transactional).
 */
async function createTableIfMissing(queryRunner: QueryRunner, table: IValuationTable): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const exists = await queryRunner.hasTable(table.name);
	if (!exists) {
		await queryRunner.query(createTableStatement(dialect, table));
	}
	for (const index of [...tenantOrganizationBaseIndexes(table.name), ...ownIndexes(dialect, table)]) {
		await createIndexIfMissing(queryRunner, table.name, index);
	}
	for (const foreignKey of foreignKeysOf(table)) {
		await addForeignKeyIfMissing(queryRunner, table.name, foreignKey);
	}
}

/** Creates the tables in order: a table comes after the tables its foreign keys name. */
export async function createTablesIfMissing(
	queryRunner: QueryRunner,
	tables: readonly IValuationTable[]
): Promise<void> {
	for (const table of tables) {
		await createTableIfMissing(queryRunner, table);
	}
}

/** Drops the tables, the ones that name the others first; their indexes, foreign keys and triggers go with them. */
export async function dropTables(queryRunner: QueryRunner, tables: readonly IValuationTable[]): Promise<void> {
	const dependentFirst = [...tables].reverse();
	for (const table of dependentFirst) {
		await dropTableIfExists(queryRunner, table.name);
	}
}
