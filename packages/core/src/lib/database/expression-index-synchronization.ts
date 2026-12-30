// cspell:ignore indexrelid indrelid relname relnamespace regnamespace indexprs
import { DataSource } from 'typeorm';
import { IndexMetadata } from 'typeorm/metadata/IndexMetadata';
import { DatabaseTypeEnum } from '@gauzy/config';

/** The indexes of the current schema with an expression among their key parts, each with its table. */
const POSTGRES_EXPRESSION_INDEXES = `
	SELECT "table"."relname" AS "table", "index"."relname" AS "name"
	FROM "pg_index" "entry"
	JOIN "pg_class" "index" ON "index"."oid" = "entry"."indexrelid"
	JOIN "pg_class" "table" ON "table"."oid" = "entry"."indrelid"
	WHERE "table"."relnamespace" = current_schema()::regnamespace AND "entry"."indexprs" IS NOT NULL`;

interface HeldIndex {
	table: string;
	name: string;
}

/**
 * Leaves to its migration, on PostgreSQL, every index an entity declares that the database holds with an expression
 * among its key parts, such as a unique rule folding a missing organization to the nil UUID with `COALESCE`.
 *
 * Schema synchronization reads an index by its key columns only. It read such an index without its expression parts
 * and rebuilt it on the declared columns, which lost the expression; when every part was an expression it read no
 * index at all and failed creating the declared one a second time. A database synchronization built alone holds no
 * such index, so it keeps getting every declared one.
 *
 * Returns the indexes it took out of synchronization, the ones declared without it left aside.
 */
export async function leaveExpressionIndexesToMigrations(dataSource: DataSource): Promise<IndexMetadata[]> {
	const left: IndexMetadata[] = [];
	if ((dataSource.options.type as DatabaseTypeEnum) !== DatabaseTypeEnum.postgres) {
		return left;
	}
	const held: HeldIndex[] = await dataSource.query(POSTGRES_EXPRESSION_INDEXES);
	const heldNames = new Set(held.map(qualifiedName));
	for (const metadata of dataSource.entityMetadatas) {
		for (const index of metadata.indices) {
			const name = qualifiedName({ table: metadata.tableName, name: String(index.name) });
			if (heldNames.has(name) && index.synchronize) {
				index.synchronize = false;
				left.push(index);
			}
		}
	}
	return left;
}

/**
 * Runs `build`, a schema synchronization of `dataSource`, with the indexes PostgreSQL holds on an expression left to
 * their migrations, then gives them back to synchronization: a later one that drops the schema first builds them again.
 */
export async function withExpressionIndexesLeftToMigrations<T>(
	dataSource: DataSource,
	build: () => Promise<T>
): Promise<T> {
	const left = await leaveExpressionIndexesToMigrations(dataSource);
	try {
		return await build();
	} finally {
		for (const index of left) {
			index.synchronize = true;
		}
	}
}

function qualifiedName(index: HeldIndex): string {
	return `${index.table}.${index.name}`;
}
