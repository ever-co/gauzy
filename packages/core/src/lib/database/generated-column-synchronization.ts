import { DataSource } from 'typeorm';
import { MetadataTableType } from 'typeorm/driver/types/MetadataTableType';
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
