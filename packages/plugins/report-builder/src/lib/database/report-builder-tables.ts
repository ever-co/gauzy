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
	quoteIdentifierFor,
	sqliteTenantOrganizationForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys
} from '@gauzy/core';

/** One column of a report builder table besides the tenant and organization base columns. */
export interface IReportBuilderColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
}

/** An index of a report builder table. */
export interface IReportBuilderIndex extends MigrationIndexSpec {
	/**
	 * For a unique key over `organizationId`: the tenant's own rows (no organization) share one scope, as the rows
	 * of one organization do. No dialect compares two NULLs equal, so the raw column would let those rows repeat a
	 * key; a missing organization counts as the nil UUID instead, in the index expression on PostgreSQL and SQLite
	 * and through the generated `organizationKey` column on MySQL, which no entity maps.
	 */
	readonly sharesMissingOrganization?: boolean;
}

/** A report builder table: its own columns, indexes and foreign keys, beside those of the base entity. */
export interface IReportBuilderTable {
	readonly table: string;
	/** The prefix of its index and constraint names. */
	readonly prefix: string;
	readonly columns: readonly IReportBuilderColumn[];
	readonly indexes: readonly IReportBuilderIndex[];
	readonly foreignKeys: readonly MigrationForeignKeySpec[];
}

/** What a missing organization counts as in a unique key the tenant's own rows share. */
const NO_ORGANIZATION = '00000000-0000-0000-0000-000000000000';

/** MySQL's copy of `organizationId` for those keys: an index holds no expression on MariaDB or MySQL 5.7. */
const MYSQL_ORGANIZATION_KEY = 'organizationKey';

/** A reference to a row (a user, a role, a dashboard, a row of the plugin's own tables). */
export function idColumn(required: boolean): MigrationColumnType {
	return withNullability({ postgres: 'uuid', mysql: 'varchar(36)', sqlite: 'varchar' }, required);
}

export function varcharColumn(length: number, required: boolean): MigrationColumnType {
	const type = `varchar(${length})`;
	return withNullability({ postgres: type, mysql: type, sqlite: type }, required);
}

/** JSON and long text: `text`, and `longtext` on MySQL, whose `text` holds 64 KB at most. */
export function textColumn(required: boolean): MigrationColumnType {
	return withNullability({ postgres: 'text', mysql: 'longtext', sqlite: 'text' }, required);
}

export function integerColumn(required: boolean): MigrationColumnType {
	return withNullability({ postgres: 'integer', mysql: 'int', sqlite: 'integer' }, required);
}

/** A whole number that starts at `initial`. */
export function countColumn(initial: number): MigrationColumnType {
	return {
		postgres: `integer NOT NULL DEFAULT ${initial}`,
		mysql: `int NOT NULL DEFAULT ${initial}`,
		sqlite: `integer NOT NULL DEFAULT (${initial})`
	};
}

export function timestampColumn(): MigrationColumnType {
	return { postgres: 'TIMESTAMP', mysql: 'datetime(6) NULL', sqlite: 'datetime' };
}

/** A flag that starts `false`. */
export function flagColumn(): MigrationColumnType {
	return {
		postgres: 'boolean NOT NULL DEFAULT false',
		mysql: 'tinyint NOT NULL DEFAULT 0',
		sqlite: 'boolean NOT NULL DEFAULT (0)'
	};
}

/** A value of a closed list that starts at `initial`. */
export function stateColumn(length: number, initial: string): MigrationColumnType {
	const type = `varchar(${length}) NOT NULL DEFAULT '${initial}'`;
	return { postgres: type, mysql: type, sqlite: type };
}

function withNullability(type: MigrationColumnType, required: boolean): MigrationColumnType {
	if (required) {
		return {
			postgres: `${type.postgres} NOT NULL`,
			mysql: `${type.mysql} NOT NULL`,
			sqlite: `${type.sqlite} NOT NULL`
		};
	}
	return { postgres: type.postgres, mysql: `${type.mysql} NULL`, sqlite: type.sqlite };
}

/** The table's own columns as the dialect's `CREATE TABLE` spells them. */
function ownColumns(dialect: MigrationDialect, spec: IReportBuilderTable): string {
	return spec.columns
		.map((column) => `${quoteIdentifierFor(dialect, column.name)} ${column.type[dialect]}`)
		.join(', ');
}

/** SQLite declares foreign keys inside `CREATE TABLE` only. */
function sqliteForeignKeyClauses(spec: IReportBuilderTable): string[] {
	const clauses = [sqliteTenantOrganizationForeignKeys(spec.prefix)];
	for (const foreignKey of spec.foreignKeys) {
		const name = quoteIdentifierFor('sqlite', foreignKey.name);
		const column = quoteIdentifierFor('sqlite', foreignKey.column);
		const references = quoteIdentifierFor('sqlite', foreignKey.references);
		clauses.push(
			`CONSTRAINT ${name} FOREIGN KEY (${column}) REFERENCES ${references} ("id") ON DELETE ${foreignKey.onDelete} ON UPDATE NO ACTION`
		);
	}
	return clauses;
}

function createTableStatement(dialect: MigrationDialect, spec: IReportBuilderTable): string {
	const table = quoteIdentifierFor(dialect, spec.table);
	const columns = `${tenantOrganizationBaseColumns(dialect)}, ${ownColumns(dialect, spec)}`;
	if (dialect === 'postgres') {
		const primaryKey = quoteIdentifierFor(dialect, `PK_${spec.prefix}`);
		return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, CONSTRAINT ${primaryKey} PRIMARY KEY ("id"))`;
	}
	if (dialect === 'mysql') {
		const mysqlColumns = `${columns}${mysqlOrganizationKeyColumn(spec)}`;
		return `CREATE TABLE IF NOT EXISTS ${table} (${mysqlColumns}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`;
	}
	return `CREATE TABLE IF NOT EXISTS ${table} (${columns}, ${sqliteForeignKeyClauses(spec).join(', ')})`;
}

function foldsMissingOrganization(index: IReportBuilderIndex): boolean {
	return index.unique === true && index.sharesMissingOrganization === true;
}

/**
 * The `organizationKey` of a MySQL table with a key the tenant's own rows share; empty otherwise. VIRTUAL: the
 * table's organization foreign key cascades from `organizationId`, and InnoDB refuses a cascading action on a base
 * column of a STORED generated column. A unique index on a VIRTUAL column holds the same rule, as `noChannelKey`
 * does on `sequence`.
 */
function mysqlOrganizationKeyColumn(spec: IReportBuilderTable): string {
	if (!spec.indexes.some(foldsMissingOrganization)) {
		return '';
	}
	const key = quoteIdentifierFor('mysql', MYSQL_ORGANIZATION_KEY);
	const organizationId = quoteIdentifierFor('mysql', 'organizationId');
	return `, ${key} varchar(36) GENERATED ALWAYS AS (IFNULL(${organizationId}, '${NO_ORGANIZATION}')) VIRTUAL`;
}

/** `organizationId` as a unique key the tenant's own rows share reads it on PostgreSQL or SQLite. */
function sharedOrganizationColumn(dialect: MigrationDialect, column: string): string {
	const quoted = quoteIdentifierFor(dialect, column);
	if (column !== 'organizationId') {
		return quoted;
	}
	return `COALESCE(${quoted}, '${NO_ORGANIZATION}')`;
}

/** `organizationId` as a unique key the tenant's own rows share reads it on MySQL. */
function mysqlSharedOrganizationColumn(column: string): string {
	if (column !== 'organizationId') {
		return column;
	}
	return MYSQL_ORGANIZATION_KEY;
}

/**
 * Creates the index unless it exists. An expression index is written here, on PostgreSQL under the set's lock and
 * on SQLite with its single writer, so no other process creates it in between; MySQL indexes a generated column and
 * goes through the shared helper.
 */
async function createReportBuilderIndex(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	table: string,
	index: IReportBuilderIndex
): Promise<void> {
	if (!foldsMissingOrganization(index)) {
		await createIndexIfMissing(queryRunner, table, index);
		return;
	}
	if (dialect === 'mysql') {
		const columns = index.columns.map(mysqlSharedOrganizationColumn);
		await createIndexIfMissing(queryRunner, table, { name: index.name, columns, unique: true });
		return;
	}
	if (await hasIndex(queryRunner, table, index.name)) {
		return;
	}
	const name = quoteIdentifierFor(dialect, index.name);
	const tableName = quoteIdentifierFor(dialect, table);
	const columns = index.columns.map((column) => sharedOrganizationColumn(dialect, column)).join(', ');
	await queryRunner.query(`CREATE UNIQUE INDEX ${name} ON ${tableName} (${columns})`);
}

/**
 * Creates the table with the base entity's columns, indexes and foreign keys and its own, each only when it is
 * missing, so running the migration again issues no DDL.
 */
export async function createReportBuilderTable(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	spec: IReportBuilderTable
): Promise<void> {
	await queryRunner.query(createTableStatement(dialect, spec));
	for (const index of [...tenantOrganizationBaseIndexes(spec.prefix), ...spec.indexes]) {
		await createReportBuilderIndex(queryRunner, dialect, spec.table, index);
	}
	for (const foreignKey of [...tenantOrganizationForeignKeys(spec.prefix), ...spec.foreignKeys]) {
		await addForeignKeyIfMissing(queryRunner, spec.table, foreignKey);
	}
}

/** Drops the tables in reverse order, so a table goes before the table its foreign keys name. */
export async function dropReportBuilderTables(
	queryRunner: QueryRunner,
	specs: readonly IReportBuilderTable[]
): Promise<void> {
	for (const spec of [...specs].reverse()) {
		await dropTableIfExists(queryRunner, spec.table);
	}
}
