import { QueryRunner } from 'typeorm';
import {
	createCoreTableIfMissing,
	dropTableIfExists,
	ICoreTableSpec,
	MigrationColumnType,
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	quoteIdentifierFor,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

export const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36)', sqlite: 'varchar' };
export const INTEGER: MigrationColumnType = { postgres: 'integer', mysql: 'int', sqlite: 'integer' };
export const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text', sqlite: 'text' };
export const DATE: MigrationColumnType = { postgres: 'date', mysql: 'date', sqlite: 'date' };
/** The type `@JsonColumn` maps on each database. */
export const JSON_DATA: MigrationColumnType = { postgres: 'jsonb', mysql: 'json', sqlite: 'text' };

/** Days or hours, as the core balance columns keep them. */
export const QUANTITY: MigrationColumnType = {
	postgres: 'numeric(10,2)',
	mysql: 'decimal(10,2)',
	sqlite: 'numeric(10,2)'
};

export function varchar(length: number): MigrationColumnType {
	return {
		postgres: `character varying(${length})`,
		mysql: `varchar(${length})`,
		sqlite: `varchar(${length})`
	};
}

/** One column of a table of the plugin, after the columns of the base entity. */
export interface ITimeOffTableColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly nullable?: boolean;
}

/** A table of the plugin; every one extends the tenant and organization base entity. */
export interface ITimeOffTable {
	readonly name: string;
	readonly columns: readonly ITimeOffTableColumn[];
	readonly indexes: readonly MigrationIndexSpec[];
	readonly foreignKeys: readonly MigrationForeignKeySpec[];
}

function columnDefinition(dialect: MigrationDialect, column: ITimeOffTableColumn): string {
	const definition = `${quoteIdentifierFor(dialect, column.name)} ${column.type[dialect]}`;
	if (column.nullable !== true) {
		return `${definition} NOT NULL`;
	}
	return dialect === 'mysql' ? `${definition} NULL` : definition;
}

function ownColumns(dialect: MigrationDialect, table: ITimeOffTable): string {
	return table.columns.map((column) => columnDefinition(dialect, column)).join(', ');
}

/** The table as the core builder creates it: the base entity's indexes and foreign keys, then its own. */
function coreTableOf(table: ITimeOffTable): ICoreTableSpec {
	return {
		name: table.name,
		primaryKey: `PK_${table.name}_id`,
		columns: {
			postgres: ownColumns('postgres', table),
			mysql: ownColumns('mysql', table),
			sqlite: ownColumns('sqlite', table)
		},
		indexes: [...tenantOrganizationBaseIndexes(table.name), ...table.indexes],
		foreignKeys: [...tenantOrganizationForeignKeys(table.name), ...table.foreignKeys]
	};
}

/**
 * Creates the tables in order, a table after the ones its foreign keys name. Each table, index and foreign key is
 * created only where it is missing, so running it again changes nothing, and completes a run MySQL stopped half way
 * (its DDL is not transactional).
 */
export async function createTablesIfMissing(queryRunner: QueryRunner, tables: readonly ITimeOffTable[]): Promise<void> {
	for (const table of tables) {
		await createCoreTableIfMissing(queryRunner, coreTableOf(table));
	}
}

/** Drops the tables, the ones that name the others first; their indexes and foreign keys go with them. */
export async function dropTables(queryRunner: QueryRunner, tables: readonly ITimeOffTable[]): Promise<void> {
	const dependentFirst = [...tables].reverse();
	for (const table of dependentFirst) {
		await dropTableIfExists(queryRunner, table.name);
	}
}
