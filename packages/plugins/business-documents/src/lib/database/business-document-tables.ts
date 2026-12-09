import { QueryRunner } from 'typeorm';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	dropTableIfExists,
	hasConstraint,
	MigrationColumnType,
	MigrationDialect,
	MigrationIndexSpec,
	migrationDialect,
	quoteIdentifierFor,
	sqliteTenantOrganizationForeignKeys,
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
export const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime', sqlite: 'datetime' };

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

/** Amounts and quantities, at the money kernel's storage scale. */
export const AMOUNT = decimal(20, 6);
/** Exchange rates. */
export const RATE = decimal(20, 10);
export const PERCENT = decimal(9, 4);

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

/** One column of a table of the engine, after the columns of the base entity. */
export interface IBusinessDocumentColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
	readonly nullable?: boolean;
	readonly default?: MigrationColumnType;
}

/**
 * A reference from one table of the engine to another. The core foreign key helpers take `CASCADE` and `SET NULL`
 * only, so the set writes these itself; the tenant and organization keys still go through the core helpers.
 */
export interface IBusinessDocumentForeignKey {
	readonly name: string;
	readonly column: string;
	readonly references: string;
	/** `RESTRICT` refuses deleting a row another row still names, a document a link starts from for example. */
	readonly onDelete: 'CASCADE' | 'RESTRICT';
}

/** A rule unique among the rows that are not deleted. */
export interface IBusinessDocumentLiveUnique {
	readonly name: string;
	readonly columns: readonly string[];
	/** The columns whose null leaves the row out of the rule, a draft that has no number yet for example. */
	readonly exemptWhenNull?: readonly string[];
}

/** A table of the engine; every one extends the tenant and organization base entity. */
export interface IBusinessDocumentTableSpec {
	readonly name: string;
	readonly columns: readonly IBusinessDocumentColumn[];
	readonly indexes?: readonly MigrationIndexSpec[];
	readonly liveUniques?: readonly IBusinessDocumentLiveUnique[];
	readonly foreignKeys?: readonly IBusinessDocumentForeignKey[];
}

/**
 * MySQL has no partial index: a row that is not deleted takes the shared key `'0'` and competes in the unique rule,
 * a deleted one takes its own id and never collides. The same column as the platform's other tables; no entity
 * declares it.
 */
const MYSQL_DELETED_KEY = "`deletedKey` varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED";

function nullability(dialect: MigrationDialect, column: IBusinessDocumentColumn): string {
	if (column.nullable !== true) {
		return ' NOT NULL';
	}
	if (dialect === 'mysql') {
		return ' NULL';
	}
	return '';
}

function defaultClause(dialect: MigrationDialect, column: IBusinessDocumentColumn): string {
	if (!column.default) {
		return '';
	}
	return ` DEFAULT ${column.default[dialect]}`;
}

function columnDefinition(dialect: MigrationDialect, column: IBusinessDocumentColumn): string {
	const name = quoteIdentifierFor(dialect, column.name);
	return `${name} ${column.type[dialect]}${nullability(dialect, column)}${defaultClause(dialect, column)}`;
}

function hasLiveUniques(table: IBusinessDocumentTableSpec): boolean {
	return (table.liveUniques ?? []).length > 0;
}

function ownColumns(dialect: MigrationDialect, table: IBusinessDocumentTableSpec): string[] {
	const columns = table.columns.map((column) => columnDefinition(dialect, column));
	const needsDeletedKey = dialect === 'mysql' && hasLiveUniques(table);
	if (needsDeletedKey) {
		columns.push(MYSQL_DELETED_KEY);
	}
	return columns;
}

function sqliteReference(foreignKey: IBusinessDocumentForeignKey): string {
	const name = quoteIdentifierFor('sqlite', foreignKey.name);
	const column = quoteIdentifierFor('sqlite', foreignKey.column);
	const references = quoteIdentifierFor('sqlite', foreignKey.references);
	return `CONSTRAINT ${name} FOREIGN KEY (${column}) REFERENCES ${references} ("id") ON DELETE ${foreignKey.onDelete} ON UPDATE NO ACTION`;
}

/** The `CREATE TABLE` of the dialect; SQLite declares every foreign key there, the only place it takes one. */
export function createTableStatement(dialect: MigrationDialect, table: IBusinessDocumentTableSpec): string {
	const name = quoteIdentifierFor(dialect, table.name);
	const columns = [tenantOrganizationBaseColumns(dialect), ...ownColumns(dialect, table)].join(', ');
	if (dialect === 'postgres') {
		const primaryKey = quoteIdentifierFor(dialect, `PK_${table.name}_id`);
		return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, CONSTRAINT ${primaryKey} PRIMARY KEY ("id"))`;
	}
	if (dialect === 'mysql') {
		return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`;
	}
	const references = (table.foreignKeys ?? []).map(sqliteReference);
	const constraints = [sqliteTenantOrganizationForeignKeys(table.name), ...references].join(', ');
	return `CREATE TABLE IF NOT EXISTS ${name} (${columns}, ${constraints})`;
}

function livePredicate(unique: IBusinessDocumentLiveUnique): string {
	const notNull = (unique.exemptWhenNull ?? []).map((column) => `"${column}" IS NOT NULL`);
	return ['"deletedAt" IS NULL', ...notNull].join(' AND ');
}

/**
 * The live rule as an index of the dialect. On MySQL the generated `deletedKey` joins the tuple, and a null in an
 * exempt column leaves the row out on its own: MySQL's unique index never compares a null.
 */
function liveUniqueIndex(dialect: MigrationDialect, unique: IBusinessDocumentLiveUnique): MigrationIndexSpec {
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
export function tableIndexes(dialect: MigrationDialect, table: IBusinessDocumentTableSpec): MigrationIndexSpec[] {
	const live = (table.liveUniques ?? []).map((unique) => liveUniqueIndex(dialect, unique));
	return [...tenantOrganizationBaseIndexes(table.name), ...(table.indexes ?? []), ...live];
}

/** Adds a reference between two tables of the engine unless it exists, on PostgreSQL and MySQL. */
async function addReferenceIfMissing(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	table: string,
	foreignKey: IBusinessDocumentForeignKey
): Promise<void> {
	if (await hasConstraint(queryRunner, table, foreignKey.name)) {
		return;
	}
	const tableName = quoteIdentifierFor(dialect, table);
	const constraint = quoteIdentifierFor(dialect, foreignKey.name);
	const column = quoteIdentifierFor(dialect, foreignKey.column);
	const references = quoteIdentifierFor(dialect, foreignKey.references);
	const id = quoteIdentifierFor(dialect, 'id');
	await queryRunner.query(
		`ALTER TABLE ${tableName} ADD CONSTRAINT ${constraint} FOREIGN KEY (${column}) REFERENCES ${references}(${id}) ON DELETE ${foreignKey.onDelete} ON UPDATE NO ACTION`
	);
}

async function addForeignKeys(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	table: IBusinessDocumentTableSpec
): Promise<void> {
	if (dialect === 'sqlite') {
		return;
	}
	for (const foreignKey of tenantOrganizationForeignKeys(table.name)) {
		await addForeignKeyIfMissing(queryRunner, table.name, foreignKey);
	}
	for (const foreignKey of table.foreignKeys ?? []) {
		await addReferenceIfMissing(queryRunner, dialect, table.name, foreignKey);
	}
}

/**
 * Creates the table unless it exists, then each index and foreign key it lacks, so running it again issues no DDL
 * and completes a run MySQL stopped half way (its DDL is not transactional).
 */
export async function createTableIfMissing(queryRunner: QueryRunner, table: IBusinessDocumentTableSpec): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	const exists = await queryRunner.hasTable(table.name);
	if (!exists) {
		await queryRunner.query(createTableStatement(dialect, table));
	}
	for (const index of tableIndexes(dialect, table)) {
		await createIndexIfMissing(queryRunner, table.name, index);
	}
	await addForeignKeys(queryRunner, dialect, table);
}

/** Creates the tables in order: a table comes after the tables its foreign keys name. */
export async function createTablesIfMissing(
	queryRunner: QueryRunner,
	tables: readonly IBusinessDocumentTableSpec[]
): Promise<void> {
	for (const table of tables) {
		await createTableIfMissing(queryRunner, table);
	}
}

/** Drops the tables, the ones that name the others first; their indexes and foreign keys go with them. */
export async function dropTables(
	queryRunner: QueryRunner,
	tables: readonly IBusinessDocumentTableSpec[]
): Promise<void> {
	const dependentFirst = [...tables].reverse();
	for (const table of dependentFirst) {
		await dropTableIfExists(queryRunner, table.name);
	}
}
