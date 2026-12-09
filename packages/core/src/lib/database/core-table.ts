import { QueryRunner } from 'typeorm';
import {
	addForeignKeyIfMissing,
	createIndexIfMissing,
	migrationDialect,
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	quoteIdentifierFor,
	sqliteForeignKeys,
	tenantOrganizationBaseColumns
} from './migration-helpers';

/**
 * A table of a core entity that extends `TenantOrganizationBaseEntity`, as a migration creates it. Its keys and indexes
 * carry the names TypeORM gives the entity's, so TypeORM's schema diff finds nothing to change.
 */
export interface ICoreTableSpec {
	readonly name: string;
	readonly primaryKey: string;
	/** The entity's own columns, after the base entity's, per dialect. */
	readonly columns: Readonly<Record<MigrationDialect, string>>;
	readonly indexes: readonly MigrationIndexSpec[];
	readonly foreignKeys: readonly MigrationForeignKeySpec[];
}

/** TypeORM's names for the indexes of the base entity's columns on one table. */
export interface IBaseEntityIndexNames {
	readonly createdByUserId: string;
	readonly updatedByUserId: string;
	readonly deletedByUserId: string;
	readonly isActive: string;
	readonly isArchived: string;
	readonly tenantId: string;
	readonly organizationId: string;
}

/** TypeORM's names for the foreign keys of the base entity's columns on one table. */
export interface IBaseEntityForeignKeyNames {
	readonly createdByUserId: string;
	readonly updatedByUserId: string;
	readonly deletedByUserId: string;
	readonly tenantId: string;
	readonly organizationId: string;
}

/** One index per base entity column, as the base entity declares them. */
export function baseEntityIndexes(names: IBaseEntityIndexNames): MigrationIndexSpec[] {
	return Object.entries(names).map(([column, name]) => ({ name, columns: [column] }));
}

/**
 * The base entity's foreign keys, with its rules: a row goes with the user who created, changed or deleted it, its
 * tenant and its organization, and follows a change of its organization's id.
 */
export function baseEntityForeignKeys(names: IBaseEntityForeignKeyNames): MigrationForeignKeySpec[] {
	return [
		{ name: names.createdByUserId, column: 'createdByUserId', references: 'user', onDelete: 'CASCADE' },
		{ name: names.updatedByUserId, column: 'updatedByUserId', references: 'user', onDelete: 'CASCADE' },
		{ name: names.deletedByUserId, column: 'deletedByUserId', references: 'user', onDelete: 'CASCADE' },
		{ name: names.tenantId, column: 'tenantId', references: 'tenant', onDelete: 'CASCADE' },
		{
			name: names.organizationId,
			column: 'organizationId',
			references: 'organization',
			onDelete: 'CASCADE',
			onUpdate: 'CASCADE'
		}
	];
}

/**
 * Creates the table unless it exists, then each index and foreign key it lacks, so running it again issues no DDL. SQLite
 * declares the foreign keys inside `CREATE TABLE`, the only place it takes them.
 */
export async function createCoreTableIfMissing(queryRunner: QueryRunner, table: ICoreTableSpec): Promise<void> {
	const dialect = migrationDialect(queryRunner);
	await queryRunner.query(createTableStatement(dialect, table));
	for (const index of table.indexes) {
		await createIndexIfMissing(queryRunner, table.name, index);
	}
	for (const foreignKey of table.foreignKeys) {
		await addForeignKeyIfMissing(queryRunner, table.name, foreignKey);
	}
}

function createTableStatement(dialect: MigrationDialect, table: ICoreTableSpec): string {
	const tableName = quoteIdentifierFor(dialect, table.name);
	const columns = `${tenantOrganizationBaseColumns(dialect)}, ${table.columns[dialect]}`;
	if (dialect === 'postgres') {
		const primaryKey = quoteIdentifierFor(dialect, table.primaryKey);
		return `CREATE TABLE IF NOT EXISTS ${tableName} (${columns}, CONSTRAINT ${primaryKey} PRIMARY KEY ("id"))`;
	}
	if (dialect === 'mysql') {
		return `CREATE TABLE IF NOT EXISTS ${tableName} (${columns}, PRIMARY KEY (\`id\`)) ENGINE=InnoDB`;
	}
	return `CREATE TABLE IF NOT EXISTS ${tableName} (${columns}, ${sqliteForeignKeys(table.foreignKeys)})`;
}
