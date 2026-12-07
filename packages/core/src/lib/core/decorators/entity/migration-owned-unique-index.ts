import { IndexOptions } from 'typeorm';
import { isBetterSqlite3, isMySQL, isSqlite } from '@gauzy/config';

/**
 * The options of a unique rule among the rows `where` names. MySQL has no partial index, so its migration holds the
 * rule through key columns the entity does not map, and schema synchronization must leave that index as it is: it
 * would rebuild it on the declared columns without `where`. PostgreSQL and SQLite hold the rule as declared, so
 * synchronization keeps it there and creates it on a new database.
 */
export function migrationOwnedUniqueIndex(where: string): IndexOptions {
	const synchronize = !isMySQL();
	return uniqueRuleOptions(where, synchronize);
}

/**
 * The options of a unique rule among the rows `where` names, whose migration folds a nullable scope column to the nil
 * UUID so the rows without a tenant or an organization still compete: a `COALESCE` key part on PostgreSQL and SQLite,
 * a generated key column on MySQL. The entity declares the plain columns.
 *
 * PostgreSQL schema synchronization reads the index without its folded parts and would rebuild it on the plain
 * columns, and it does not read an index of folded parts only, which it then fails to create a second time: the index
 * is left to its migration there, as on MySQL. SQLite synchronization rebuilds it on the plain columns, without the
 * fold: TypeORM copies a SQLite table to change its columns and writes a folded part back as a column named "null",
 * so an index left as the migration wrote it would fail the first column change of the table.
 */
export function migrationOwnedFoldedUniqueIndex(where: string): IndexOptions {
	const synchronize = isSqlite() || isBetterSqlite3();
	return uniqueRuleOptions(where, synchronize);
}

/**
 * TypeORM reads `synchronize` on every form of its index decorator, while its types declare it only on the form
 * without columns.
 */
function uniqueRuleOptions(where: string, synchronize: boolean): IndexOptions {
	const options: IndexOptions & { synchronize: boolean } = { unique: true, where, synchronize };
	return options;
}
