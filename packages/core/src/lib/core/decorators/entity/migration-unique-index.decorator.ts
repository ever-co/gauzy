import { Column, ColumnOptions, Index, IndexOptions } from 'typeorm';
import { isMySQL, isPostgres } from '@gauzy/config';
import { MultiORMEnum, getORMType } from '../../utils';
import { applyMikroOrmIndex } from './column-index.decorator';

const NOT_DECLARED: ClassDecorator = () => undefined;

/**
 * A generated column a MySQL migration adds so that a unique index can hold a rule MySQL has no partial index for, as
 * the migration writes it.
 */
export interface MigrationKeyColumn {
	/** The column, as the migration names it. */
	readonly name: string;
	readonly type: 'varchar' | 'tinyint';
	readonly length?: number;
	/** The expression the migration computes the column with, as written. */
	readonly expression: string;
	readonly storage: 'STORED' | 'VIRTUAL';
}

/** `'0'` while the row is live and its own id once it is deleted: live rows collide on it, deleted rows never do. */
export const DELETED_KEY: MigrationKeyColumn = {
	name: 'deletedKey',
	type: 'varchar',
	length: 36,
	expression: "IF(`deletedAt` IS NULL, '0', `id`)",
	storage: 'STORED'
};

/**
 * The organization, or the nil UUID without one, so that the rows without an organization still compete.
 *
 * Virtual where some migrations store it: MySQL refuses the cascading foreign key synchronization adds to
 * `organizationId` beside a stored column computed from it, and indexes a virtual column all the same. Synchronization
 * rebuilds a stored one virtual, with the rules on it.
 */
export const ORGANIZATION_KEY: MigrationKeyColumn = {
	name: 'organizationKey',
	type: 'varchar',
	length: 36,
	expression: "IFNULL(`organizationId`, '00000000-0000-0000-0000-000000000000')",
	storage: 'VIRTUAL'
};

/** `1` while the row is the live default and NULL otherwise: NULL key parts never collide. */
export const LIVE_DEFAULT_KEY: MigrationKeyColumn = {
	name: 'isDefaultKey',
	type: 'tinyint',
	expression: 'IF(`isDefault` = 1 AND `deletedAt` IS NULL, 1, NULL)',
	storage: 'STORED'
};

/** `1` while the row is the live primary one and NULL otherwise: NULL key parts never collide. */
export const LIVE_PRIMARY_KEY: MigrationKeyColumn = {
	name: 'isPrimaryKey',
	type: 'tinyint',
	expression: 'IF(`isPrimary` = 1 AND `deletedAt` IS NULL, 1, NULL)',
	storage: 'STORED'
};

/**
 * Declares, for TypeORM only and on MySQL only, the generated key columns the table's MySQL migrations add for its
 * unique rules. Schema synchronization drops every column no entity maps, which took the columns out of the rules'
 * indexes; declared, they stay on a migrated database and a new one gets them. They map no property and are never
 * read or written: MySQL computes them.
 */
export function MigrationKeyColumns(...columns: MigrationKeyColumn[]): ClassDecorator {
	if (!isMySQL()) {
		return NOT_DECLARED;
	}
	return (target) => {
		for (const column of columns) {
			Column(keyColumnOptions(column))(target.prototype, column.name);
		}
	};
}

function keyColumnOptions(column: MigrationKeyColumn): ColumnOptions {
	return {
		type: column.type,
		length: column.length,
		asExpression: column.expression,
		generatedType: column.storage,
		nullable: true,
		select: false,
		insert: false,
		update: false
	};
}

/**
 * Declares, for TypeORM only, a unique rule among the rows `where` names whose migration holds it as a partial index
 * on PostgreSQL and SQLite, where schema synchronization keeps it on a migrated database and creates it on a new one.
 *
 * MySQL has no partial index: the migration holds the rule on `mysqlColumns`, among them the generated key columns
 * `MigrationKeyColumns` declares, and the rule is declared there on the same columns.
 */
export function MigrationPartialUniqueIndex(
	name: string,
	columns: string[],
	where: string,
	mysqlColumns: string[]
): ClassDecorator {
	if (isMySQL()) {
		return onKeyColumns(name, mysqlColumns);
	}
	return Index(name, columns, { unique: true, where });
}

/**
 * Declares a unique rule for TypeORM as `MigrationPartialUniqueIndex` does, and for MikroORM as `ColumnIndex` does
 * under `DB_ORM=mikro-orm`, on the plain columns, for a table whose entity declared the rule with `ColumnIndex`.
 */
export function MultiORMPartialUniqueIndex(
	name: string,
	columns: string[],
	where: string,
	mysqlColumns: string[]
): ClassDecorator {
	const typeOrmIndex = MigrationPartialUniqueIndex(name, columns, where, mysqlColumns);
	return (target) => {
		typeOrmIndex(target);
		if (getORMType() === MultiORMEnum.MikroORM) {
			applyMikroOrmIndex(target, undefined as never, name, columns as never[], { unique: true, where });
		}
	};
}

/** The rule on MySQL, on the columns its migration indexes. */
function onKeyColumns(name: string, mysqlColumns: string[]): ClassDecorator {
	return Index(name, mysqlColumns, { unique: true });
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
 * which writes a folded part as a column named "null". The rule is not declared there, so synchronization drops it,
 * like any index no entity declares.
 *
 * On MySQL the migration folds the scope into a generated key column, and the rule is declared on `mysqlColumns` as
 * `MigrationPartialUniqueIndex` declares it.
 */
export function MigrationFoldedUniqueIndex(
	name: string,
	columns: string[],
	where: string,
	mysqlColumns: string[]
): ClassDecorator {
	if (isMySQL()) {
		return onKeyColumns(name, mysqlColumns);
	}
	if (isPostgres()) {
		return Index(name, columns, leftToMigration(where));
	}
	return NOT_DECLARED;
}

/**
 * TypeORM reads `synchronize` on every form of its index decorator, while its types declare it only on the form
 * without columns.
 */
function leftToMigration(where: string): IndexOptions {
	const options: IndexOptions & { synchronize: boolean } = { unique: true, where, synchronize: false };
	return options;
}
