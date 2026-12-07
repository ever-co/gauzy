import { Index, IndexOptions } from 'typeorm';
import { isMySQL, isPostgres } from '@gauzy/config';

const NOT_DECLARED: ClassDecorator = () => undefined;

/**
 * Declares, for TypeORM only, a unique rule among the rows `where` names whose migration holds it as a partial index
 * on PostgreSQL and SQLite, where schema synchronization keeps it on a migrated database and creates it on a new one.
 *
 * MySQL has no partial index: the migration holds the rule through generated key columns the entity does not map, and
 * synchronization drops those columns. The rule is not declared there, so synchronization drops the index first, like
 * any index no entity declares: a declared index would lose only its key columns and become a stricter rule.
 */
export function MigrationPartialUniqueIndex(name: string, columns: string[], where: string): ClassDecorator {
	if (isMySQL()) {
		return NOT_DECLARED;
	}
	return Index(name, columns, { unique: true, where });
}

/**
 * Declares, for TypeORM only, a unique rule among the rows `where` names whose migration folds a nullable tenant or
 * organization to the nil UUID, so the rows without one still compete. The entity can only name the plain columns.
 *
 * On PostgreSQL the rule is left to its migration: synchronization reads the index without its folded parts and would
 * rebuild it on the plain columns, so a migrated database keeps it and a new one gets none.
 *
 * SQLite synchronization would also rebuild it on the plain columns, and that index would keep a later migration that
 * folds the rule from installing it; an index left to its migration fails TypeORM's next copy of the table instead,
 * which writes a folded part as a column named "null". On MySQL the rule lives in key columns, as for
 * `MigrationPartialUniqueIndex`. The rule is not declared on either, so synchronization drops it there, like any
 * index no entity declares.
 */
export function MigrationFoldedUniqueIndex(name: string, columns: string[], where: string): ClassDecorator {
	if (!isPostgres()) {
		return NOT_DECLARED;
	}
	return Index(name, columns, leftToMigration(where));
}

/**
 * TypeORM reads `synchronize` on every form of its index decorator, while its types declare it only on the form
 * without columns.
 */
function leftToMigration(where: string): IndexOptions {
	const options: IndexOptions & { synchronize: boolean } = { unique: true, where, synchronize: false };
	return options;
}
