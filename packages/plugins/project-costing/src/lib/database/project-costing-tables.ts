import { QueryRunner } from 'typeorm';
import {
	createCoreTableIfMissing,
	dropTableIfExists,
	ICoreTableSpec,
	MigrationColumnType,
	MigrationDialect,
	migrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	quoteIdentifierFor,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

export const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36)', sqlite: 'varchar' };
export const INTEGER: MigrationColumnType = { postgres: 'integer', mysql: 'int', sqlite: 'integer' };
export const BIGINT: MigrationColumnType = { postgres: 'bigint', mysql: 'bigint', sqlite: 'bigint' };
export const BOOLEAN: MigrationColumnType = { postgres: 'boolean', mysql: 'tinyint', sqlite: 'boolean' };
export const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text', sqlite: 'text' };
export const DATE: MigrationColumnType = { postgres: 'date', mysql: 'date', sqlite: 'date' };
export const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime', sqlite: 'datetime' };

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

/** Amounts of money, and rates per hour. */
export const AMOUNT = decimal(20, 6);
export const EXCHANGE_RATE = decimal(20, 10);
export const MULTIPLIER = decimal(6, 3);
export const HOURS = decimal(12, 2);
/** A share out of 100. */
export const PERCENT = decimal(5, 2);

/** A default as each dialect writes it in `CREATE TABLE`: SQLite wraps the literal in parentheses. */
function literalDefault(postgres: string, mysql: string, sqlite: string): MigrationColumnType {
	return { postgres, mysql, sqlite: `(${sqlite})` };
}

export const TRUE_DEFAULT = literalDefault('true', '1', '1');
export const FALSE_DEFAULT = literalDefault('false', '0', '0');

export function numberDefault(value: number): MigrationColumnType {
	return literalDefault(`${value}`, `${value}`, `${value}`);
}

export function textDefault(value: string): MigrationColumnType {
	const quoted = `'${value}'`;
	return literalDefault(quoted, quoted, quoted);
}

/** One column of a table of the plugin, after the columns of the base entity. */
export interface IProjectCostingColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly nullable?: boolean;
	readonly default?: MigrationColumnType;
}

/** A rule unique among the rows that are not deleted. */
export interface IProjectCostingLiveUnique {
	readonly name: string;
	readonly columns: readonly string[];
}

/** A table of the plugin; every one extends the tenant and organization base entity. */
export interface IProjectCostingTable {
	readonly name: string;
	readonly columns: readonly IProjectCostingColumn[];
	readonly indexes?: readonly MigrationIndexSpec[];
	readonly liveUniques?: readonly IProjectCostingLiveUnique[];
	readonly foreignKeys?: readonly MigrationForeignKeySpec[];
}

/**
 * MySQL has no partial index: a row that is not deleted takes the shared key `'0'` and competes in the unique rule,
 * a deleted one takes its own id and never collides. The entity declares it with `MigrationKeyColumns(DELETED_KEY)`.
 */
const MYSQL_DELETED_KEY = "`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED";

function nullability(dialect: MigrationDialect, column: IProjectCostingColumn): string {
	if (column.nullable !== true) {
		return ' NOT NULL';
	}
	if (dialect === 'mysql') {
		return ' NULL';
	}
	return '';
}

function defaultClause(dialect: MigrationDialect, column: IProjectCostingColumn): string {
	if (!column.default) {
		return '';
	}
	return ` DEFAULT ${column.default[dialect]}`;
}

function columnDefinition(dialect: MigrationDialect, column: IProjectCostingColumn): string {
	const name = quoteIdentifierFor(dialect, column.name);
	return `${name} ${column.type[dialect]}${nullability(dialect, column)}${defaultClause(dialect, column)}`;
}

function ownColumns(dialect: MigrationDialect, table: IProjectCostingTable): string {
	const columns = table.columns.map((column) => columnDefinition(dialect, column));
	const needsDeletedKey = dialect === 'mysql' && (table.liveUniques ?? []).length > 0;
	if (needsDeletedKey) {
		columns.push(MYSQL_DELETED_KEY);
	}
	return columns.join(', ');
}

/** The live rule as an index of the dialect: a partial one, or on MySQL one the generated `deletedKey` joins. */
function liveUniqueIndex(dialect: MigrationDialect, unique: IProjectCostingLiveUnique): MigrationIndexSpec {
	if (dialect === 'mysql') {
		return { name: unique.name, columns: [...unique.columns, 'deletedKey'], unique: true };
	}
	const live = '"deletedAt" IS NULL';
	return { name: unique.name, columns: unique.columns, unique: true, where: { postgres: live, sqlite: live } };
}

/** The table as the core builder creates it on the dialect: the base entity's indexes and keys, then its own. */
export function coreTableOf(dialect: MigrationDialect, table: IProjectCostingTable): ICoreTableSpec {
	const live = (table.liveUniques ?? []).map((unique) => liveUniqueIndex(dialect, unique));
	return {
		name: table.name,
		primaryKey: `PK_${table.name}_id`,
		columns: {
			postgres: ownColumns('postgres', table),
			mysql: ownColumns('mysql', table),
			sqlite: ownColumns('sqlite', table)
		},
		indexes: [...tenantOrganizationBaseIndexes(table.name), ...(table.indexes ?? []), ...live],
		foreignKeys: [...tenantOrganizationForeignKeys(table.name), ...(table.foreignKeys ?? [])]
	};
}

/**
 * Creates the tables in order, a table after the ones its foreign keys name. Each table, index and foreign key is
 * created only where it is missing, so running it again changes nothing, and completes a run MySQL stopped half way
 * (its DDL is not transactional).
 */
export async function createTablesIfMissing(
	queryRunner: QueryRunner,
	tables: readonly IProjectCostingTable[]
): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	for (const table of tables) {
		await createCoreTableIfMissing(queryRunner, coreTableOf(dialect, table));
	}
}

/** Drops the tables, the ones that name the others first; their indexes and foreign keys go with them. */
export async function dropTables(queryRunner: QueryRunner, tables: readonly IProjectCostingTable[]): Promise<void> {
	const dependentFirst = [...tables].reverse();
	for (const table of dependentFirst) {
		await dropTableIfExists(queryRunner, table.name);
	}
}
