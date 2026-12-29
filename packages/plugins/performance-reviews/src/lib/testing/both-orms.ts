/**
 * Loads the entities the way the platform does with `DB_ORM=mikro-orm`, which registers them with both ORMs, and maps
 * their columns and rules for SQLite, whatever the shell has set. A spec imports it before anything else.
 */
process.env['DB_ORM'] = 'mikro-orm';
process.env['DB_TYPE'] = 'better-sqlite3';
