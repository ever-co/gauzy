import { IndexOptions } from 'typeorm';
import { isMySQL } from '@gauzy/config';

/**
 * The options of a unique rule among the rows `where` names. MySQL has no partial index, so its migration holds the
 * rule through key columns the entity does not map, and schema synchronization must leave that index as it is: it
 * would rebuild it on the declared columns without `where`. PostgreSQL and SQLite hold the rule as declared, so
 * synchronization keeps it there and creates it on a new database.
 *
 * TypeORM reads `synchronize` on every form of its index decorator, while its types declare it only on the form
 * without columns.
 */
export function migrationOwnedUniqueIndex(where: string): IndexOptions {
	const synchronize = !isMySQL();
	const options: IndexOptions & { synchronize: boolean } = { unique: true, where, synchronize };
	return options;
}
