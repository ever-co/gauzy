import 'reflect-metadata';

const HIDDEN_COLUMN_METADATA = 'gauzy:hidden-column';

/**
 * Records that a column is declared `hidden: true`. MikroORM reads the option itself, and only while it is the active
 * ORM; TypeORM has none, so without this record nothing would know of it under `DB_ORM=typeorm`.
 *
 * @param prototype The prototype of the class that declares the column.
 * @param property The column's property.
 */
export function markHiddenColumn(prototype: object, property: string): void {
	Reflect.defineMetadata(HIDDEN_COLUMN_METADATA, true, prototype, property);
}

/** Whether the column is declared `hidden: true`, by the class or by one it extends. */
export function isMarkedHiddenColumn(prototype: object, property: string): boolean {
	return Reflect.getMetadata(HIDDEN_COLUMN_METADATA, prototype, property) === true;
}
