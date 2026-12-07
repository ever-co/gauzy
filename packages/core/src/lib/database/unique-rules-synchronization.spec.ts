import 'reflect-metadata';

import { MigrationInterface, QueryRunner, getMetadataArgsStorage } from 'typeorm';
import { CreateSequenceTable1791000000000 } from './migrations/1791000000000-CreateSequenceTable';
import { CreateIdempotencyKeyTable1791000000010 } from './migrations/1791000000010-CreateIdempotencyKeyTable';
import { CreateChannelAndRegionTables1791000000085 } from './migrations/1791000000085-CreateChannelAndRegionTables';
import { CreateMeasurementTables1791000000155 } from './migrations/1791000000155-CreateMeasurementTables';
import { CreatePaymentTermTables1791000000160 } from './migrations/1791000000160-CreatePaymentTermTables';
import { CreateAddressRoleTable1791000000165 } from './migrations/1791000000165-CreateAddressRoleTable';
import { ScopeIdempotencyKeyByTenant1791000000557 } from './migrations/1791000000557-ScopeIdempotencyKeyByTenant';
import { AddTimeLogOneRunningTimerPerEmployee1791000018800 } from './migrations/1791000018800-AddTimeLogOneRunningTimerPerEmployee';

/**
 * The unique rules the migrations create, as schema synchronization (`DB_SYNCHRONIZE`) meets them on a database the
 * migrations built. Synchronization compares the entity metadata with the database and rewrites what differs: it
 * drops a unique index no entity declares, rebuilds one on the declared columns when it reads other columns, and drops
 * every column no entity maps. So each rule is declared, and left to its migration wherever synchronization would
 * rebuild it in another form:
 *
 * - on MySQL, which has no partial index, the migrations hold the rules through generated key columns no entity maps,
 *   so the table and its rules are left to them;
 * - on PostgreSQL, a rule that folds a nullable scope column with `COALESCE` reads back without its folded part, and
 *   one made of folded parts only does not read back at all, so it is left to its migration;
 * - on SQLite, which reads a folded part back as a column without a name, a folded rule is rebuilt on its plain
 *   columns, without the fold, because TypeORM would write that part back as a column named "null" the next time it
 *   copies the table to change a column.
 *
 * The migrations are recorded without a server; the entities are loaded again for each database type, which a class
 * reads when it is decorated.
 */

type EntityClass = abstract new (...args: never[]) => object;

/** A table whose unique rules its migrations hold in a form synchronization cannot rebuild on every database. */
interface MigrationOwnedTable {
	/** The table, as the migrations name it. */
	table: string;
	/** The entity mapping the table, required while the modules are loaded for one database type. */
	entity: () => EntityClass;
	/** The migrations that create the table and its unique rules, in the order they run. */
	migrations: MigrationInterface[];
	/** The generated key columns MySQL holds the rules through, which no entity maps. */
	mysqlKeyColumns: string[];
}

const TABLES: MigrationOwnedTable[] = [
	{
		table: 'region',
		entity: () => require('../region/region.entity').Region,
		migrations: [new CreateChannelAndRegionTables1791000000085()],
		mysqlKeyColumns: ['deletedKey', 'isDefaultKey', 'organizationKey']
	},
	{
		table: 'channel',
		entity: () => require('../channel/channel.entity').Channel,
		migrations: [new CreateChannelAndRegionTables1791000000085()],
		mysqlKeyColumns: ['deletedKey', 'isDefaultKey', 'organizationKey']
	},
	{
		table: 'channel_domain',
		entity: () => require('../channel-domain/channel-domain.entity').ChannelDomain,
		migrations: [new CreateChannelAndRegionTables1791000000085()],
		mysqlKeyColumns: ['deletedKey', 'isPrimaryKey']
	},
	{
		table: 'region_country',
		entity: () => require('../region-country/region-country.entity').RegionCountry,
		migrations: [new CreateChannelAndRegionTables1791000000085()],
		mysqlKeyColumns: ['deletedKey']
	},
	{
		table: 'channel_region',
		entity: () => require('../channel-region/channel-region.entity').ChannelRegion,
		migrations: [new CreateChannelAndRegionTables1791000000085()],
		mysqlKeyColumns: ['deletedKey', 'isDefaultKey']
	},
	{
		table: 'time_log',
		entity: () => require('../time-tracking/time-log/time-log.entity').TimeLog,
		migrations: [new AddTimeLogOneRunningTimerPerEmployee1791000018800()],
		mysqlKeyColumns: ['runningTimerKey']
	},
	{
		table: 'sequence',
		entity: () => require('../sequence/sequence.entity').Sequence,
		migrations: [new CreateSequenceTable1791000000000()],
		mysqlKeyColumns: ['deletedKey', 'noChannelKey', 'organizationKey']
	},
	{
		table: 'unit',
		entity: () => require('../measurement/unit.entity').Unit,
		migrations: [new CreateMeasurementTables1791000000155()],
		mysqlKeyColumns: ['deletedKey', 'isReferenceKey', 'organizationKey']
	},
	{
		table: 'payment_term',
		entity: () => require('../payment-term/payment-term.entity').PaymentTerm,
		migrations: [new CreatePaymentTermTables1791000000160()],
		mysqlKeyColumns: ['deletedKey', 'isDefaultKey', 'organizationKey']
	},
	{
		table: 'address_role',
		entity: () => require('../address-role/address-role.entity').AddressRole,
		migrations: [new CreateAddressRoleTable1791000000165()],
		mysqlKeyColumns: ['deletedKey']
	},
	{
		table: 'idempotency_key',
		entity: () => require('../idempotency/idempotency-key.entity').IdempotencyKey,
		migrations: [new CreateIdempotencyKeyTable1791000000010(), new ScopeIdempotencyKeyByTenant1791000000557()],
		mysqlKeyColumns: ['deletedKey', 'organizationKey', 'tenantKey']
	}
];

/** The databases whose migrations index the declared columns, folded or not. */
const PARTIAL_INDEX_TYPES = ['postgres', 'better-sqlite3'];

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

const entitiesByType = new Map<string, Promise<Map<string, EntityClass>>>();

/** The entity of `table` as an installation on `type` decorates it, every entity being loaded once per type. */
async function entityOn(type: string, table: MigrationOwnedTable): Promise<EntityClass> {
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
		it('declares every unique rule the migrations create, on the columns they index', async () => {
			for (const type of [...PARTIAL_INDEX_TYPES, 'mysql']) {
				const statements = await recordedStatements(type, table.migrations);
				const migrated = migratedUniqueIndexes(statements, table.table);
				const declared = declaredUniqueIndexes(await entityOn(type, table));
				expect({ type, names: declared.map((index) => index.name) }).toEqual({
					type,
					names: sortedNames(migrated)
				});
			}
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

		it('synchronizes every rule on SQLite, a folded one on its plain columns', async () => {
			for (const index of declaredUniqueIndexes(await entityOn('better-sqlite3', table))) {
				const synchronized = index.synchronize !== false;
				expect({ name: index.name, synchronized }).toEqual({ name: index.name, synchronized: true });
			}
		});

		it('leaves the table and its unique rules to the migrations on MySQL, which holds them through key columns the entity does not map', async () => {
			const entity = await entityOn('mysql', table);
			const statements = await recordedStatements('mysql', table.migrations);
			const migrated = migratedUniqueIndexes(statements, table.table);
			const mapped = mappedColumns(entity);
			const unmapped = migratedColumns(statements, table.table).filter((column) => !mapped.includes(column));

			expect(unmapped.sort((first, second) => first.localeCompare(second))).toEqual(table.mysqlKeyColumns);
			expect(isSynchronized(entity)).toBe(false);
			for (const index of declaredUniqueIndexes(entity)) {
				const keyParts = migrated.get(String(index.name))?.keyParts;
				const sameColumns = JSON.stringify(keyParts) === JSON.stringify(index.columns);
				const synchronized = index.synchronize !== false;
				expect({ name: index.name, sameColumns, synchronized }).toEqual({
					name: index.name,
					sameColumns: false,
					synchronized: false
				});
			}
		});

		it('synchronizes the table on PostgreSQL and SQLite, where the migrations create only columns the entity maps', async () => {
			for (const type of PARTIAL_INDEX_TYPES) {
				const entity = await entityOn(type, table);
				const mapped = mappedColumns(entity);
				const statements = await recordedStatements(type, table.migrations);
				const unmapped = migratedColumns(statements, table.table).filter((column) => !mapped.includes(column));
				expect({ type, unmapped, synchronized: isSynchronized(entity) }).toEqual({
					type,
					unmapped: [],
					synchronized: true
				});
			}
		});
	});
});
