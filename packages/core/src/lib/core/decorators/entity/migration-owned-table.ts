import { isMySQL } from '@gauzy/config';

/**
 * The entity options of a table whose MySQL schema its migration owns. MySQL has no partial index, so the migration
 * holds the table's "unique among live rows" rules through generated key columns no entity maps, and schema
 * synchronization drops every column the entity does not map, which takes it out of those unique indexes. On MySQL
 * the table is therefore left out of synchronization; PostgreSQL and SQLite hold the rules as declared and
 * synchronize the table as before.
 */
export function migrationOwnedTable<T extends object>(options: T): T & { synchronize: boolean } {
	const synchronize = !isMySQL();
	return { ...options, synchronize };
}
