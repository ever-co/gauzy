import 'reflect-metadata';

import { MigrationInterface, QueryRunner, getMetadataArgsStorage } from 'typeorm';
import { CreateSequenceTable1791000000000 } from './migrations/1791000000000-CreateSequenceTable';
import { CreateIdempotencyKeyTable1791000000010 } from './migrations/1791000000010-CreateIdempotencyKeyTable';
import { CreateMeasurementTables1791000000155 } from './migrations/1791000000155-CreateMeasurementTables';
import { CreatePaymentTermTables1791000000160 } from './migrations/1791000000160-CreatePaymentTermTables';
import { CreateAddressRoleTable1791000000165 } from './migrations/1791000000165-CreateAddressRoleTable';
import { ScopeIdempotencyKeyByTenant1791000000557 } from './migrations/1791000000557-ScopeIdempotencyKeyByTenant';

/**
 * The unique rules the migrations create, as schema synchronization (`DB_SYNCHRONIZE`) meets them. Synchronization
 * compares the entity metadata with the database and rewrites what differs: it drops a unique index no entity
 * declares, rebuilds one on the declared columns when it reads other columns, and drops every column no entity maps.
 * Each table stays synchronized on every database, so a database built by synchronization alone keeps working, and
 * each rule is declared where synchronization keeps it as its migration wrote it:
 *
 * - on PostgreSQL every rule is declared: one that folds a nullable scope column with `COALESCE` reads back without
 *   its folded part, so it is left to its migration, and the others are synchronized;
 * - on SQLite only the rules without a folded part are declared: synchronization would rebuild a folded one on its
 *   plain columns, and fails to copy a table that keeps one, writing its folded part as a column named "null";
 * - on MySQL, which has no partial index, the migrations hold the rules through generated key columns no entity maps,
 *   so no rule is declared and synchronization drops those indexes before the columns.
 *
 * The migrations are recorded without a server; the entities are loaded again for each database type, which a class
 * reads when it is decorated.
 */

type EntityClass = abstract new (...args: never[]) => object;

/** A table whose migrations hold unique rules synchronization keeps only on some databases. */
interface MigratedTable {
	/** The table, as the migrations name it. */
	table: string;
	/** The entity mapping the table, required while the modules are loaded for one database type. */
	entity: () => EntityClass;
	/** The migrations that create the table and its unique rules, in the order they run. */
	migrations: MigrationInterface[];
}

const TABLES: MigratedTable[] = [
	{
		table: 'sequence',
		entity: () => require('../sequence/sequence.entity').Sequence,
		migrations: [new CreateSequenceTable1791000000000()]
	},
	{
		table: 'unit',
		entity: () => require('../measurement/unit.entity').Unit,
		migrations: [new CreateMeasurementTables1791000000155()]
	},
	{
		table: 'payment_term',
		entity: () => require('../payment-term/payment-term.entity').PaymentTerm,
		migrations: [new CreatePaymentTermTables1791000000160()]
	},
	{
		table: 'address_role',
		entity: () => require('../address-role/address-role.entity').AddressRole,
		migrations: [new CreateAddressRoleTable1791000000165()]
	},
	{
		table: 'idempotency_key',
		entity: () => require('../idempotency/idempotency-key.entity').IdempotencyKey,
		migrations: [new CreateIdempotencyKeyTable1791000000010(), new ScopeIdempotencyKeyByTenant1791000000557()]
	}
];

/** The databases whose migrations index the declared columns, folded or not. */
const PARTIAL_INDEX_TYPES = ['postgres', 'better-sqlite3'];

const DATABASE_TYPES = [...PARTIAL_INDEX_TYPES, 'mysql'];

const QUOTED_NAME = '[`"](\\w+)[`"]';

/** The statements the migrations run on a database of `type` without the tables, recorded without a server. */
async function recordedStatements(type: string, migrations: MigrationInterface[]): Promise<string[]> {
	const statements: string[] = [];
	const createdTables = new Set<string>();
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		hasTable: async (table: string) => createdTables.has(table),
		hasColumn: async () => false,
		query: async (sql: string) => {
			statements.push(sql);
			const created = new RegExp(`^CREATE TABLE ${QUOTED_NAME}`).exec(sql)?.[1];
			if (created) {
				createdTables.add(created);
			}
			return [];
		}
	} as unknown as QueryRunner;
	for (const migration of migrations) {
		await migration.up(queryRunner);
	}
	return statements;
}

/** The columns the statements give `table`: those of its `CREATE TABLE` and those added to it afterwards. */
function migratedColumns(statements: string[], table: string): string[] {
	const columns: string[] = [];
	for (const sql of statements) {
		if (new RegExp(`^CREATE TABLE [\`"]${table}[\`"]`).test(sql)) {
			const definitions = sql.matchAll(/(?:\(|, )[`"](\w+)[`"] (?=[a-z]|TIMESTAMP)/g);
			columns.push(...[...definitions].map((definition) => definition[1]));
		}
		const added = new RegExp(`^ALTER TABLE [\`"]${table}[\`"] ADD (?:COLUMN )?${QUOTED_NAME} `).exec(sql)?.[1];
		if (added) {
			columns.push(added);
		}
	}
	return columns;
}

/** The unique indexes the migrations of `table` leave on a database of `type`, by name. */
async function migratedUniqueIndexesOn(type: string, table: MigratedTable): Promise<Map<string, MigratedUniqueIndex>> {
	const statements = await recordedStatements(type, table.migrations);
	return migratedUniqueIndexes(statements, table.table);
}

/** A unique index the migrations leave on a table. */
interface MigratedUniqueIndex {
	keyParts: string[];
	/** The condition after `WHERE`, as written, when the index has one. */
	condition?: string;
}

/** The unique indexes the statements leave on `table`, by name. */
function migratedUniqueIndexes(statements: string[], table: string): Map<string, MigratedUniqueIndex> {
	const indexes = new Map<string, MigratedUniqueIndex>();
	const createIndex = new RegExp(`^CREATE UNIQUE INDEX (?:IF NOT EXISTS )?${QUOTED_NAME} ON [\`"]${table}[\`"] \\(`);
	const dropIndex = new RegExp(`^DROP INDEX (?:IF EXISTS )?${QUOTED_NAME}`);
	for (const sql of statements) {
		if (new RegExp(`^CREATE TABLE [\`"]${table}[\`"]`).test(sql)) {
			for (const inline of sql.matchAll(new RegExp(`UNIQUE INDEX ${QUOTED_NAME} \\(`, 'g'))) {
				indexes.set(inline[1], { keyParts: keyPartsFrom(sql, Number(inline.index) + inline[0].length) });
			}
		}
		const created = createIndex.exec(sql);
		if (created) {
			indexes.set(created[1], { keyParts: keyPartsFrom(sql, created[0].length), condition: conditionOf(sql) });
		}
		const dropped = dropIndex.exec(sql)?.[1];
		if (dropped) {
			indexes.delete(dropped);
		}
	}
	return indexes;
}

/** The key parts listed from `start` to the parenthesis that closes the list: a column unquoted, an expression as written. */
function keyPartsFrom(sql: string, start: number): string[] {
	const parts: string[] = [];
	let part = '';
	let depth = 0;
	for (const character of sql.slice(start)) {
		const closesList = character === ')' && depth === 0;
		if (closesList) {
			parts.push(part);
			break;
		}
		const endsPart = character === ',' && depth === 0;
		if (endsPart) {
			parts.push(part);
			part = '';
			continue;
		}
		depth += nestingChange(character);
		part += character;
	}
	return parts.map(unquotedKeyPart);
}

function nestingChange(character: string): number {
	if (character === '(') {
		return 1;
	}
	if (character === ')') {
		return -1;
	}
	return 0;
}

function unquotedKeyPart(part: string): string {
	const trimmed = part.trim();
	const column = /^[`"](\w+)[`"]$/.exec(trimmed)?.[1];
	return column ?? trimmed;
}

function conditionOf(sql: string): string | undefined {
	return /\sWHERE\s([\s\S]+)$/.exec(sql)?.[1];
}

/** A condition without identifier quotes and with single spaces, so that only what it tests is compared. */
function normalizedCondition(condition: string | undefined): string | undefined {
	if (condition === undefined) {
		return undefined;
	}
	const unquoted = condition.replace(/[`"]/g, '');
	const spaced = unquoted.replace(/\s+/g, ' ');
	return spaced.trim();
}

/** The column a key part folds to the nil UUID, if it is a folded part. */
function foldedColumnOf(part: string): string | undefined {
	return /^COALESCE\("(\w+)", '0{8}-0{4}-0{4}-0{4}-0{12}'\)$/.exec(part)?.[1];
}

/** The columns a rule indexes, a folded part read as the column it folds. */
function plainColumnsOf(parts: string[]): string[] {
	return parts.map((part) => foldedColumnOf(part) ?? part);
}

function isFolded(parts: string[]): boolean {
	return parts.some((part) => foldedColumnOf(part) !== undefined);
}

/** The unique indexes TypeORM records for the entity, by name. */
function declaredUniqueIndexes(entity: EntityClass) {
	const indexes = getMetadataArgsStorage().indices.filter((index) => index.target === entity && index.unique);
	return indexes.sort((first, second) => String(first.name).localeCompare(String(second.name)));
}

/** The columns TypeORM maps for the entity, the ones of its base classes included. */
function mappedColumns(entity: EntityClass): string[] {
	const targets: unknown[] = [];
	let target: unknown = entity;
	while (target !== Function.prototype) {
		targets.push(target);
		target = Object.getPrototypeOf(target);
	}
	const columns = getMetadataArgsStorage().columns.filter((column) => targets.includes(column.target));
	return columns.map((column) => column.options.name ?? column.propertyName);
}

function isSynchronized(entity: EntityClass): boolean {
	const table = getMetadataArgsStorage().tables.find((entry) => entry.target === entity);
	return table?.synchronize !== false;
}

function sortedNames(indexes: Map<string, MigratedUniqueIndex>): string[] {
	return [...indexes.keys()].sort((first, second) => first.localeCompare(second));
}

/** The indexes among `indexes` without a folded key part. */
function withoutFoldedParts(indexes: Map<string, MigratedUniqueIndex>): Map<string, MigratedUniqueIndex> {
	const plain = [...indexes].filter(([, index]) => !isFolded(index.keyParts));
	return new Map(plain);
}

const entitiesByType = new Map<string, Promise<Map<string, EntityClass>>>();

/** The entity of `table` as an installation on `type` decorates it, every entity being loaded once per type. */
async function entityOn(type: string, table: MigratedTable): Promise<EntityClass> {
	if (!entitiesByType.has(type)) {
		entitiesByType.set(type, loadEntitiesOn(type));
	}
	const entities = await entitiesByType.get(type);
	return entities?.get(table.table) as EntityClass;
}

async function loadEntitiesOn(type: string): Promise<Map<string, EntityClass>> {
	const previousType = process.env.DB_TYPE;
	process.env.DB_TYPE = type;
	const entities = new Map<string, EntityClass>();
	try {
		await jest.isolateModulesAsync(async () => {
			require('../core/entities/internal');
			for (const table of TABLES) {
				entities.set(table.table, table.entity());
			}
		});
	} finally {
		restoreDatabaseType(previousType);
	}
	return entities;
}

function restoreDatabaseType(previousType: string | undefined): void {
	if (previousType === undefined) {
		delete process.env.DB_TYPE;
		return;
	}
	process.env.DB_TYPE = previousType;
}

describe('the unique rules the migrations create, under schema synchronization', () => {
	beforeAll(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterAll(() => {
		jest.restoreAllMocks();
	});

	describe.each(TABLES)('$table', (table) => {
		it('declares on PostgreSQL every unique rule the migrations create, and on SQLite those without a folded part', async () => {
			const onPostgres = await migratedUniqueIndexesOn('postgres', table);
			const onSqlite = await migratedUniqueIndexesOn('better-sqlite3', table);
			const declaredOnPostgres = declaredUniqueIndexes(await entityOn('postgres', table));
			const declaredOnSqlite = declaredUniqueIndexes(await entityOn('better-sqlite3', table));

			expect({
				postgres: declaredOnPostgres.map((index) => index.name),
				sqlite: declaredOnSqlite.map((index) => index.name)
			}).toEqual({
				postgres: sortedNames(onPostgres),
				sqlite: sortedNames(withoutFoldedParts(onSqlite))
			});
		});

		it('declares every unique rule on the columns its migration indexes, a folded part read as its column', async () => {
			for (const type of PARTIAL_INDEX_TYPES) {
				const migrated = migratedUniqueIndexes(await recordedStatements(type, table.migrations), table.table);
				for (const index of declaredUniqueIndexes(await entityOn(type, table))) {
					const columns = plainColumnsOf(migrated.get(String(index.name))?.keyParts ?? []);
					expect({ type, name: index.name, columns }).toEqual({
						type,
						name: index.name,
						columns: index.columns
					});
				}
			}
		});

		it('declares every unique rule with the condition its migration writes', async () => {
			for (const type of PARTIAL_INDEX_TYPES) {
				const migrated = migratedUniqueIndexes(await recordedStatements(type, table.migrations), table.table);
				for (const index of declaredUniqueIndexes(await entityOn(type, table))) {
					const migratedCondition = normalizedCondition(migrated.get(String(index.name))?.condition);
					const declaredCondition = normalizedCondition(index.where);
					expect({ type, name: index.name, condition: declaredCondition }).toEqual({
						type,
						name: index.name,
						condition: migratedCondition
					});
				}
			}
		});

		it('leaves each folded rule to its migration on PostgreSQL, which reads it back without its folded part', async () => {
			const migrated = migratedUniqueIndexes(await recordedStatements('postgres', table.migrations), table.table);

			for (const index of declaredUniqueIndexes(await entityOn('postgres', table))) {
				const folded = isFolded(migrated.get(String(index.name))?.keyParts ?? []);
				const synchronized = index.synchronize !== false;
				expect({ name: index.name, folded, synchronized }).toEqual({
					name: index.name,
					folded,
					synchronized: !folded
				});
			}
		});

		it('synchronizes every rule it declares on SQLite', async () => {
			for (const index of declaredUniqueIndexes(await entityOn('better-sqlite3', table))) {
				const synchronized = index.synchronize !== false;
				expect({ name: index.name, synchronized }).toEqual({ name: index.name, synchronized: true });
			}
		});

		it('declares no unique rule on MySQL, where every rule of the migrations holds a key column the entity does not map', async () => {
			const entity = await entityOn('mysql', table);
			const mapped = mappedColumns(entity);
			const migrated = await migratedUniqueIndexesOn('mysql', table);
			const onKeyColumns = [...migrated.values()].map((index) =>
				index.keyParts.some((part) => !mapped.includes(part))
			);

			expect({ declared: declaredUniqueIndexes(entity), onKeyColumns }).toEqual({
				declared: [],
				onKeyColumns: onKeyColumns.map(() => true)
			});
		});

		it('synchronizes the table on every database', async () => {
			for (const type of DATABASE_TYPES) {
				const synchronized = isSynchronized(await entityOn(type, table));
				expect({ type, synchronized }).toEqual({ type, synchronized: true });
			}
		});

		it('creates on PostgreSQL and SQLite only columns the entity maps', async () => {
			for (const type of PARTIAL_INDEX_TYPES) {
				const mapped = mappedColumns(await entityOn(type, table));
				const statements = await recordedStatements(type, table.migrations);
				const unmapped = migratedColumns(statements, table.table).filter((column) => !mapped.includes(column));
				expect({ type, unmapped }).toEqual({ type, unmapped: [] });
			}
		});
	});
});
