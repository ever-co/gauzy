import { QueryRunner } from 'typeorm';
import {
	createCoreTableIfMissing,
	DELETED_KEY,
	dropTableIfExists,
	ICoreTableSpec,
	LIVE_PRIMARY_KEY,
	MigrationColumnType,
	MigrationDialect,
	migrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	MigrationKeyColumn,
	quoteIdentifierFor,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

export const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36)', sqlite: 'varchar' };
export const INTEGER: MigrationColumnType = { postgres: 'integer', mysql: 'int', sqlite: 'integer' };
export const BOOLEAN: MigrationColumnType = { postgres: 'boolean', mysql: 'tinyint', sqlite: 'boolean' };
export const DATE: MigrationColumnType = { postgres: 'date', mysql: 'date', sqlite: 'date' };
export const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime', sqlite: 'datetime' };

/** Text, and JSON that stays small. MySQL holds 64 KB in it. */
export const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text', sqlite: 'text' };

/** JSON of any size: a chart of a few thousand accounts is longer than a `text` column of MySQL. */
export const LONG_JSON: MigrationColumnType = { postgres: 'text', mysql: 'json', sqlite: 'text' };

export function varchar(length: number): MigrationColumnType {
	return {
		postgres: `character varying(${length})`,
		mysql: `varchar(${length})`,
		sqlite: `varchar(${length})`
	};
}

/**
 * The ids from the root of a tree down to a row, joined by `/`. MySQL stores it in one byte per character: in four, an
 * index on the whole path is longer than InnoDB accepts.
 */
export const TREE_PATH: MigrationColumnType = {
	...varchar(1024),
	mysql: 'varchar(1024) CHARACTER SET ascii'
};

/** A default as each dialect writes it in `CREATE TABLE`: SQLite wraps the literal in parentheses. */
function literalDefault(postgres: string, mysql: string, sqlite: string): MigrationColumnType {
	return { postgres, mysql, sqlite: `(${sqlite})` };
}

export const FALSE_DEFAULT = literalDefault('false', '0', '0');

export function numberDefault(value: number): MigrationColumnType {
	return literalDefault(`${value}`, `${value}`, `${value}`);
}

export function textDefault(value: string): MigrationColumnType {
	const quoted = `'${value}'`;
	return literalDefault(quoted, quoted, quoted);
}

/** One column of a table of the plugin, after the columns of the base entity. Required unless it says otherwise. */
export interface IAccountingColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly nullable?: boolean;
	readonly default?: MigrationColumnType;
}

/** Some rows of a table, for a rule that is unique among them only. */
export interface IAccountingRows {
	/** The rows, as PostgreSQL and SQLite name them in a partial index. */
	readonly where: string;
	/**
	 * MySQL has no partial index. There this generated column joins the rule: it is the same in the rows the rule
	 * counts, and unique or NULL in every other one, which then never collides.
	 */
	readonly mysqlKey: MigrationKeyColumn;
}

/** The rows that are not deleted. */
export const LIVE_ROWS: IAccountingRows = { where: '"deletedAt" IS NULL', mysqlKey: DELETED_KEY };

/** The rows that are marked as the primary one and not deleted. */
export const LIVE_PRIMARY_ROWS: IAccountingRows = {
	where: '"isPrimary" = true AND "deletedAt" IS NULL',
	mysqlKey: LIVE_PRIMARY_KEY
};

export interface IAccountingPartialUnique {
	readonly name: string;
	readonly columns: readonly string[];
	readonly among: IAccountingRows;
}

/** A table of the plugin. Every one extends the tenant and organization base entity. */
export interface IAccountingTable {
	readonly name: string;
	readonly columns: readonly IAccountingColumn[];
	readonly indexes?: readonly MigrationIndexSpec[];
	readonly partialUniques?: readonly IAccountingPartialUnique[];
	/** Beyond the tenant and the organization, which every table has. */
	readonly foreignKeys?: readonly MigrationForeignKeySpec[];
}

function nullability(dialect: MigrationDialect, column: IAccountingColumn): string {
	if (!column.nullable) {
		return ' NOT NULL';
	}
	if (dialect === 'mysql') {
		return ' NULL';
	}
	return '';
}

function columnDefinition(dialect: MigrationDialect, column: IAccountingColumn): string {
	const name = quoteIdentifierFor(dialect, column.name);
	const defaultClause = column.default ? ` DEFAULT ${column.default[dialect]}` : '';
	return `${name} ${column.type[dialect]}${nullability(dialect, column)}${defaultClause}`;
}

function generatedColumn({ name, type, length, expression, storage }: MigrationKeyColumn): string {
	const sizedType = length ? `${type}(${length})` : type;
	return `${quoteIdentifierFor('mysql', name)} ${sizedType} GENERATED ALWAYS AS (${expression}) ${storage}`;
}

/** The generated columns the partial rules of a table need on MySQL, each once. */
export function mysqlKeyColumns(table: IAccountingTable): MigrationKeyColumn[] {
	const keys = (table.partialUniques ?? []).map(({ among }) => among.mysqlKey);
	return [...new Set(keys)];
}

function columnDefinitions(dialect: MigrationDialect, table: IAccountingTable): string {
	const own = table.columns.map((column) => columnDefinition(dialect, column));
	const generated = dialect === 'mysql' ? mysqlKeyColumns(table).map(generatedColumn) : [];
	return [...own, ...generated].join(', ');
}

/** A partial rule as an index of the dialect. */
export function partialUniqueIndex(dialect: MigrationDialect, rule: IAccountingPartialUnique): MigrationIndexSpec {
	const { name, columns, among } = rule;
	if (dialect === 'mysql') {
		return { name, columns: [...columns, among.mysqlKey.name], unique: true };
	}
	return { name, columns, unique: true, where: { postgres: among.where, sqlite: among.where } };
}

/** The table as the core helper creates it on the dialect: what the base entity brings, then its own. */
function coreTableOf(dialect: MigrationDialect, table: IAccountingTable): ICoreTableSpec {
	const partialUniques = (table.partialUniques ?? []).map((rule) => partialUniqueIndex(dialect, rule));
	return {
		name: table.name,
		primaryKey: `PK_${table.name}_id`,
		columns: {
			postgres: columnDefinitions('postgres', table),
			mysql: columnDefinitions('mysql', table),
			sqlite: columnDefinitions('sqlite', table)
		},
		indexes: [...tenantOrganizationBaseIndexes(table.name), ...(table.indexes ?? []), ...partialUniques],
		foreignKeys: [...tenantOrganizationForeignKeys(table.name), ...(table.foreignKeys ?? [])]
	};
}

/**
 * Creates the tables in order, a table after the ones its foreign keys name. Each table, index and foreign key is
 * created only where it is missing, so running it again changes nothing, and it completes a run that MySQL, whose DDL
 * is not transactional, left half done.
 */
export async function createTablesIfMissing(
	queryRunner: QueryRunner,
	tables: readonly IAccountingTable[]
): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	for (const table of tables) {
		await createCoreTableIfMissing(queryRunner, coreTableOf(dialect, table));
	}
}

/** Drops the tables, the ones that name others first. Their indexes and foreign keys go with them. */
export async function dropTables(queryRunner: QueryRunner, tables: readonly IAccountingTable[]): Promise<void> {
	const dependentFirst = [...tables].reverse();
	for (const table of dependentFirst) {
		await dropTableIfExists(queryRunner, table.name);
	}
}
