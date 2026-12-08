// cspell:ignore Rdbms
import { DataSource } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { MetadataTableType } from 'typeorm/driver/types/MetadataTableType';
import { SqlInMemory } from 'typeorm/driver/SqlInMemory';
import { RdbmsSchemaBuilder } from 'typeorm/schema-builder/RdbmsSchemaBuilder';
import { DatabaseTypeEnum } from '@gauzy/config';

/** A column of the current database, with its table. */
interface HeldColumn {
	schema: string;
	table: string;
	name: string;
}

const MYSQL_TABLE = `SELECT 1 FROM \`information_schema\`.\`TABLES\` WHERE \`TABLE_SCHEMA\` = DATABASE() AND \`TABLE_NAME\` = ?`;

/** The generated columns of the current database. */
const MYSQL_GENERATED_COLUMNS = `
	SELECT \`TABLE_SCHEMA\` AS \`schema\`, \`TABLE_NAME\` AS \`table\`, \`COLUMN_NAME\` AS \`name\`
	FROM \`information_schema\`.\`COLUMNS\`
	WHERE \`TABLE_SCHEMA\` = DATABASE() AND \`GENERATION_EXPRESSION\` <> ''`;

/**
 * Records in TypeORM's metadata table, on MySQL, the expression of every generated column an entity declares and the
 * database holds without a record, such as a key column a migration created for a unique rule.
 *
 * MySQL rewrites the expression it stores, so schema synchronization compares the declared expression with the one
 * TypeORM recorded when it created the column itself. It read an empty one for a column a migration created, and
 * rebuilt the column at every synchronization: it first dropped each index holding the column with another one, which
 * MySQL refuses for the index a foreign key uses, and the whole synchronization failed. The record written is the one
 * TypeORM writes when it creates the column.
 */
export async function recordMigratedGeneratedColumns(dataSource: DataSource): Promise<void> {
	if ((dataSource.options.type as DatabaseTypeEnum) !== DatabaseTypeEnum.mysql) {
		return;
	}
	const metadataTable = dataSource.metadataTableName;
	const metadataTables: unknown[] = await dataSource.query(MYSQL_TABLE, [metadataTable]);
	if (metadataTables.length === 0) {
		// TypeORM creates the table itself as it synchronizes.
		return;
	}
	const declared = declaredExpressions(dataSource);
	const recorded = await recordedColumns(dataSource, metadataTable);
	const held: HeldColumn[] = await dataSource.query(MYSQL_GENERATED_COLUMNS);
	for (const column of held) {
		const name = qualifiedName(column.table, column.name);
		const expression = declared.get(name);
		const unrecorded = !recorded.has(name);
		if (expression !== undefined && unrecorded) {
			await dataSource.query(
				`INSERT INTO \`${metadataTable}\` (\`type\`, \`schema\`, \`table\`, \`name\`, \`value\`) VALUES (?, ?, ?, ?, ?)`,
				[MetadataTableType.GENERATED_COLUMN, column.schema, column.table, column.name, expression]
			);
		}
	}
}

/** The expression of every generated column the entities declare, by table and column. */
function declaredExpressions(dataSource: DataSource): Map<string, string> {
	const expressions = new Map<string, string>();
	for (const metadata of dataSource.entityMetadatas) {
		for (const column of metadata.columns) {
			if (column.generatedType && column.asExpression) {
				expressions.set(qualifiedName(metadata.tableName, column.databaseName), column.asExpression);
			}
		}
	}
	return expressions;
}

/** The generated columns of the current database TypeORM recorded an expression for, by table and column. */
async function recordedColumns(dataSource: DataSource, metadataTable: string): Promise<Set<string>> {
	const rows: { table: string; name: string }[] = await dataSource.query(
		`SELECT \`table\`, \`name\` FROM \`${metadataTable}\` WHERE \`type\` = ? AND \`schema\` = DATABASE()`,
		[MetadataTableType.GENERATED_COLUMN]
	);
	return new Set(rows.map((row) => qualifiedName(row.table, row.name)));
}

function qualifiedName(table: string, column: string): string {
	return `${table}.${column}`;
}

/** How the database computes a generated column, which TypeORM reads off the column's metadata. */
interface ColumnGeneration {
	column: ColumnMetadata;
	asExpression?: string;
	generatedType?: 'VIRTUAL' | 'STORED';
}

const KEY_COLUMN_GENERATIONS = new WeakMap<DataSource, ColumnGeneration[]>();

/**
 * Takes off the metadata of `dataSource` the generation of every generated column its entities never read or write:
 * the key columns of the migrations' MySQL unique rules. TypeORM reads every generated column back after it writes
 * a row, whatever the column's `select` option, which put the key columns in the statements of a running application
 * and in the rows it returns. A schema build still needs the generation: `withKeyColumnGenerations` puts it back.
 */
export function takeKeyColumnGenerations(dataSource: DataSource): void {
	const generations: ColumnGeneration[] = [];
	for (const metadata of dataSource.entityMetadatas) {
		for (const column of metadata.columns.filter(isKeyColumn)) {
			generations.push({ column, asExpression: column.asExpression, generatedType: column.generatedType });
		}
	}
	KEY_COLUMN_GENERATIONS.set(dataSource, generations);
	takeOff(generations);
}

/**
 * Runs `build`, a schema synchronization or the statements one would run, with the generation of the key columns back
 * on the metadata of `dataSource`, and takes it off again.
 */
export async function withKeyColumnGenerations<T>(dataSource: DataSource, build: () => Promise<T>): Promise<T> {
	const generations = KEY_COLUMN_GENERATIONS.get(dataSource) ?? [];
	putBack(generations);
	try {
		return await build();
	} finally {
		takeOff(generations);
	}
}

/**
 * The statements `migration:generate` writes for `dataSource`: those a schema synchronization would run, the key
 * columns' generation included, after the creation of TypeORM's metadata table where the database lacks it. TypeORM
 * records there the expression of each generated column it creates, and creates the table itself when it
 * synchronizes, but its list of statements leaves the table out.
 */
export async function migrationStatements(dataSource: DataSource): Promise<SqlInMemory> {
	return withKeyColumnGenerations(dataSource, async () => {
		const builder = dataSource.driver.createSchemaBuilder() as RdbmsSchemaBuilder;
		const statements = await builder.log();
		const metadataTable = await metadataTableStatements(dataSource, builder);
		const generated = new SqlInMemory();
		generated.upQueries = [...metadataTable.upQueries, ...statements.upQueries];
		generated.downQueries = [...metadataTable.downQueries, ...statements.downQueries];
		return generated;
	});
}

/** The creation of TypeORM's metadata table, if the entities need it and the database lacks it. */
async function metadataTableStatements(dataSource: DataSource, builder: RdbmsSchemaBuilder): Promise<SqlInMemory> {
	const queryRunner = dataSource.createQueryRunner();
	queryRunner.enableSqlMemory();
	try {
		await builder.createMetadataTableIfNecessary(queryRunner);
		return queryRunner.getMemorySql();
	} finally {
		queryRunner.disableSqlMemory();
		await queryRunner.release();
	}
}

/** A generated column no statement may read or write: MySQL computes it for a unique rule. */
function isKeyColumn(column: ColumnMetadata): boolean {
	const generated = column.generatedType !== undefined;
	const used = [column.isSelect, column.isInsert, column.isUpdate].some(Boolean);
	return generated && !used;
}

function takeOff(generations: ColumnGeneration[]): void {
	for (const generation of generations) {
		generation.column.asExpression = undefined;
		generation.column.generatedType = undefined;
	}
}

function putBack(generations: ColumnGeneration[]): void {
	for (const generation of generations) {
		generation.column.asExpression = generation.asExpression;
		generation.column.generatedType = generation.generatedType;
	}
}
