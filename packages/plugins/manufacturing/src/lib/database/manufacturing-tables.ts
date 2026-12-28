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

/**
 * A text of ASCII characters only. On MySQL it takes one byte a character instead of four, so a long one still fits in
 * an index, whose keys end at 3072 bytes there.
 */
export function asciiVarchar(length: number): MigrationColumnType {
	return { ...varchar(length), mysql: `varchar(${length}) CHARACTER SET ascii COLLATE ascii_bin` };
}

function decimal(precision: number, scale: number): MigrationColumnType {
	return {
		postgres: `numeric(${precision},${scale})`,
		mysql: `decimal(${precision},${scale})`,
		sqlite: `numeric(${precision},${scale})`
	};
}

/** Quantities, amounts of money and minutes. */
export const AMOUNT = decimal(20, 6);
/** Rates of money, exchange rates and ratios. */
export const RATE = decimal(20, 10);
/** A share out of 100. */
export const PERCENT = decimal(9, 6);

/** A default as each dialect writes it in `CREATE TABLE`: SQLite wraps the literal in parentheses. */
function literalDefault(postgres: string, mysql: string, sqlite: string): MigrationColumnType {
	return { postgres, mysql, sqlite: `(${sqlite})` };
}

const TRUE_DEFAULT = literalDefault('true', '1', '1');
const FALSE_DEFAULT = literalDefault('false', '0', '0');

export function numberDefault(value: number): MigrationColumnType {
	return literalDefault(`${value}`, `${value}`, `${value}`);
}

export function textDefault(value: string): MigrationColumnType {
	const quoted = `'${value}'`;
	return literalDefault(quoted, quoted, quoted);
}

/** One column of a table of the plugin, after the columns of the base entity. */
export interface IManufacturingColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly nullable?: boolean;
	readonly default?: MigrationColumnType;
}

/** A switch that starts off, unless `startsOn`. */
export function flag(name: string, startsOn = false): IManufacturingColumn {
	return { name, type: BOOLEAN, default: startsOn ? TRUE_DEFAULT : FALSE_DEFAULT };
}

/** A column that may be empty. */
export function optional(name: string, type: MigrationColumnType): IManufacturingColumn {
	return { name, type, nullable: true };
}

/** A rule unique among the rows that are not deleted. */
export interface IManufacturingLiveUnique {
	readonly name: string;
	readonly columns: readonly string[];
}

/** A table of the plugin; every one extends the tenant and organization base entity. */
export interface IManufacturingTable {
	readonly name: string;
	readonly columns: readonly IManufacturingColumn[];
	readonly indexes?: readonly MigrationIndexSpec[];
	readonly liveUniques?: readonly IManufacturingLiveUnique[];
	/** To the tables of the plugin only: an id of another plugin's record is kept without one. */
	readonly foreignKeys?: readonly MigrationForeignKeySpec[];
}

/**
 * MySQL has no partial index: a row that is not deleted takes the shared key `'0'` and competes in the unique rule,
 * a deleted one takes its own id and never collides. The entity declares it with `MigrationKeyColumns(DELETED_KEY)`.
 */
const MYSQL_DELETED_KEY = "`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED";

function nullability(dialect: MigrationDialect, column: IManufacturingColumn): string {
	if (column.nullable !== true) {
		return ' NOT NULL';
	}
	if (dialect === 'mysql') {
		return ' NULL';
	}
	return '';
}

function columnDefinition(dialect: MigrationDialect, column: IManufacturingColumn): string {
	const name = quoteIdentifierFor(dialect, column.name);
	const definition = `${name} ${column.type[dialect]}${nullability(dialect, column)}`;
	if (!column.default) {
		return definition;
	}
	return `${definition} DEFAULT ${column.default[dialect]}`;
}

function ownColumns(dialect: MigrationDialect, table: IManufacturingTable): string {
	const columns = table.columns.map((column) => columnDefinition(dialect, column));
	if (dialect === 'mysql' && table.liveUniques?.length) {
		columns.push(MYSQL_DELETED_KEY);
	}
	return columns.join(', ');
}

/** The live rule as an index of the dialect: a partial one, or on MySQL one the generated `deletedKey` joins. */
function liveUniqueIndex(dialect: MigrationDialect, unique: IManufacturingLiveUnique): MigrationIndexSpec {
	if (dialect === 'mysql') {
		return { name: unique.name, columns: [...unique.columns, 'deletedKey'], unique: true };
	}
	const live = '"deletedAt" IS NULL';
	return { name: unique.name, columns: unique.columns, unique: true, where: { postgres: live, sqlite: live } };
}

/** The table as the core builder creates it on the dialect: the base entity's indexes and keys, then its own. */
function coreTableOf(dialect: MigrationDialect, table: IManufacturingTable): ICoreTableSpec {
	const liveUniques = (table.liveUniques ?? []).map((unique) => liveUniqueIndex(dialect, unique));
	return {
		name: table.name,
		primaryKey: `PK_${table.name}_id`,
		columns: {
			postgres: ownColumns('postgres', table),
			mysql: ownColumns('mysql', table),
			sqlite: ownColumns('sqlite', table)
		},
		indexes: [...tenantOrganizationBaseIndexes(table.name), ...(table.indexes ?? []), ...liveUniques],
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
	tables: readonly IManufacturingTable[]
): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	for (const table of tables) {
		await createCoreTableIfMissing(queryRunner, coreTableOf(dialect, table));
	}
}

/** Drops the tables, the ones that name the others first; their indexes and foreign keys go with them. */
export async function dropTables(queryRunner: QueryRunner, tables: readonly IManufacturingTable[]): Promise<void> {
	for (const table of [...tables].reverse()) {
		await dropTableIfExists(queryRunner, table.name);
	}
}
