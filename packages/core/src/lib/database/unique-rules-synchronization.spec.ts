// cspell:ignore relname indexdef indexrelid relnamespace regnamespace conindid
import 'reflect-metadata';
import { randomBytes } from 'crypto';

import { DataSource, EntityMetadata, MigrationInterface, QueryRunner, Table, getMetadataArgsStorage } from 'typeorm';
import { CreateSequenceTable1791000000000 } from './migrations/1791000000000-CreateSequenceTable';
import { CreateIdempotencyKeyTable1791000000010 } from './migrations/1791000000010-CreateIdempotencyKeyTable';
import { CreateChannelAndRegionTables1791000000085 } from './migrations/1791000000085-CreateChannelAndRegionTables';
import { CreateMeasurementTables1791000000155 } from './migrations/1791000000155-CreateMeasurementTables';
import { CreatePaymentTermTables1791000000160 } from './migrations/1791000000160-CreatePaymentTermTables';
import { CreateAddressRoleTable1791000000165 } from './migrations/1791000000165-CreateAddressRoleTable';
import { ScopeIdempotencyKeyByTenant1791000000557 } from './migrations/1791000000557-ScopeIdempotencyKeyByTenant';
import { AddTimeLogOneRunningTimerPerEmployee1791000018800 } from './migrations/1791000018800-AddTimeLogOneRunningTimerPerEmployee';
import { MigrationLockingDataSource } from './migration-run-lock';
import { migrationStatements, withKeyColumnGenerations } from './generated-column-synchronization';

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
 * - the channel and region tables declare their folded rules on the plain columns and synchronize them, so a new
 *   database gets them on PostgreSQL and SQLite: the data source leaves to its migration a rule a PostgreSQL database
 *   holds on an expression, and SQLite rebuilds it on the plain columns;
 * - on MySQL, which has no partial index, the migrations hold each rule on generated key columns: the entity maps the
 *   key columns and declares the rule on them, so synchronization keeps both. A key column folding a missing tenant or
 *   organization is mapped virtual where a migration stores it: MySQL refuses the cascading foreign key synchronization
 *   adds to the scope column beside a stored column computed from it, so a migrated database gets it virtual.
 *
 * The migrations are recorded without a server; the entities are loaded again for each database type, which a class
 * reads when it is decorated. Synchronization then runs for real: on a SQLite database in memory, on PostgreSQL when
 * `GAUZY_MIGRATION_TEST_POSTGRES_URL` names a database, inside one transaction rolled back at the end, and on MySQL as
 * the statements it would run to create the tables, recorded without a server, and on a database it creates and drops
 * when `GAUZY_MIGRATION_TEST_MYSQL_URL` names a server.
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
	/** Whether the entity declares its folded rules on the plain columns, synchronized on every database. */
	synchronizesFoldedRules: boolean;
}

const CHANNEL_AND_REGION_TABLES = [new CreateChannelAndRegionTables1791000000085()];

const TABLES: MigratedTable[] = [
	{
		table: 'sequence',
		entity: () => require('../sequence/sequence.entity').Sequence,
		migrations: [new CreateSequenceTable1791000000000()],
		synchronizesFoldedRules: false
	},
	{
		table: 'unit',
		entity: () => require('../measurement/unit.entity').Unit,
		migrations: [new CreateMeasurementTables1791000000155()],
		synchronizesFoldedRules: false
	},
	{
		table: 'payment_term',
		entity: () => require('../payment-term/payment-term.entity').PaymentTerm,
		migrations: [new CreatePaymentTermTables1791000000160()],
		synchronizesFoldedRules: false
	},
	{
		table: 'address_role',
		entity: () => require('../address-role/address-role.entity').AddressRole,
		migrations: [new CreateAddressRoleTable1791000000165()],
		synchronizesFoldedRules: false
	},
	{
		table: 'idempotency_key',
		entity: () => require('../idempotency/idempotency-key.entity').IdempotencyKey,
		migrations: [new CreateIdempotencyKeyTable1791000000010(), new ScopeIdempotencyKeyByTenant1791000000557()],
		synchronizesFoldedRules: false
	},
	{
		table: 'channel',
		entity: () => require('../channel/channel.entity').Channel,
		migrations: CHANNEL_AND_REGION_TABLES,
		synchronizesFoldedRules: true
	},
	{
		table: 'region',
		entity: () => require('../region/region.entity').Region,
		migrations: CHANNEL_AND_REGION_TABLES,
		synchronizesFoldedRules: true
	},
	{
		table: 'channel_domain',
		entity: () => require('../channel-domain/channel-domain.entity').ChannelDomain,
		migrations: CHANNEL_AND_REGION_TABLES,
		synchronizesFoldedRules: true
	},
	{
		table: 'channel_region',
		entity: () => require('../channel-region/channel-region.entity').ChannelRegion,
		migrations: CHANNEL_AND_REGION_TABLES,
		synchronizesFoldedRules: true
	},
	{
		table: 'region_country',
		entity: () => require('../region-country/region-country.entity').RegionCountry,
		migrations: CHANNEL_AND_REGION_TABLES,
		synchronizesFoldedRules: true
	},
	{
		table: 'time_log',
		entity: () => require('../time-tracking/time-log/time-log.entity').TimeLog,
		migrations: [new AddTimeLogOneRunningTimerPerEmployee1791000018800()],
		synchronizesFoldedRules: false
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
	/** The statement that creates it, when the migration creates it on its own. */
	statement?: string;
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
			const keyParts = keyPartsFrom(sql, created[0].length);
			indexes.set(created[1], { keyParts, condition: conditionOf(sql), statement: sql });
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

/** The text from `start` to the parenthesis that closes it. */
function enclosedFrom(sql: string, start: number): string {
	let depth = 0;
	let end = start;
	while (end < sql.length) {
		const character = sql[end];
		const closes = character === ')' && depth === 0;
		if (closes) {
			break;
		}
		depth += nestingChange(character);
		end += 1;
	}
	return sql.slice(start, end);
}

const GENERATED_COLUMN = /[`"](\w+)[`"] (\w+(?:\(\d+\))?) (?:GENERATED ALWAYS )?AS \(/g;

/** The generated columns the statements give `table`, each written `name type AS (expression) storage`. */
function generatedColumns(statements: string[], table: string): string[] {
	const aboutTable = new RegExp(`^(?:CREATE|ALTER) TABLE [\`"]${table}[\`"]`);
	const columns: string[] = [];
	for (const sql of statements.filter((statement) => aboutTable.test(statement))) {
		for (const generated of sql.matchAll(GENERATED_COLUMN)) {
			const start = Number(generated.index) + generated[0].length;
			const expression = enclosedFrom(sql, start);
			const storage = /^\)\s*(STORED|VIRTUAL)/.exec(sql.slice(start + expression.length))?.[1];
			columns.push(`${generated[1]} ${generated[2]} AS (${expression}) ${storage}`);
		}
	}
	return columns.sort((first, second) => first.localeCompare(second));
}

/** The generated columns TypeORM maps for the entity, written as `generatedColumns` writes them. */
function declaredGeneratedColumns(entity: EntityClass): string[] {
	const generated = getMetadataArgsStorage().columns.filter(
		(column) => column.target === entity && column.options.generatedType !== undefined
	);
	const columns = generated.map(({ propertyName, options }) => {
		const length = lengthOf(options.length);
		return `${propertyName} ${options.type}${length} AS (${options.asExpression}) ${options.generatedType}`;
	});
	return columns.sort((first, second) => first.localeCompare(second));
}

/** The key columns of `migrated` a database of `type` holds: only MySQL holds a rule on them. */
function keyColumnsOn(type: string, migrated: string[]): string[] {
	if (type === 'mysql') {
		return migrated.map(asMapped);
	}
	return [];
}

function lengthOf(length: string | number | undefined): string {
	if (length === undefined) {
		return '';
	}
	return `(${length})`;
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

/** The MySQL key columns folding a missing tenant or organization to the nil UUID, each with the scope it folds. */
const FOLDED_SCOPE_KEYS = new Map([
	['organizationKey', 'organizationId'],
	['tenantKey', 'tenantId']
]);

function isFoldedScopeKey(column: string): boolean {
	return FOLDED_SCOPE_KEYS.has(column);
}

/** A key column definition `generatedColumns` writes as the entity maps it: a folded scope is virtual. */
function asMapped(definition: string): string {
	const name = definition.split(' ')[0];
	if (!isFoldedScopeKey(name)) {
		return definition;
	}
	return definition.replace(/ STORED$/, ' VIRTUAL');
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

/** The key parts of each index, by name in order. */
function keyPartsByName(indexes: Map<string, MigratedUniqueIndex>): [string, string[]][] {
	return sortedNames(indexes).map((name) => [name, indexes.get(name)?.keyParts ?? []]);
}

/** The indexes among `indexes` synchronization keeps on SQLite: every one for a table that synchronizes its folded rules. */
function synchronizedOnSqlite(
	table: MigratedTable,
	indexes: Map<string, MigratedUniqueIndex>
): Map<string, MigratedUniqueIndex> {
	if (table.synchronizesFoldedRules) {
		return indexes;
	}
	return withoutFoldedParts(indexes);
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
	return withModulesOn(type, async () => {
		const entities = new Map<string, EntityClass>();
		for (const table of TABLES) {
			entities.set(table.table, table.entity());
		}
		return entities;
	});
}

/**
 * Runs `use` with every core entity while the modules are loaded as an installation on `type` loads them. A data
 * source is built inside: an entity requires the class of some relations only when TypeORM reads them.
 */
async function withModulesOn<T>(type: string, use: (entities: EntityClass[]) => Promise<T>): Promise<T> {
	const previousType = process.env.DB_TYPE;
	process.env.DB_TYPE = type;
	let result: T | undefined;
	try {
		await jest.isolateModulesAsync(async () => {
			require('../core/entities/internal');
			const entities: EntityClass[] = require('../core/entities').coreEntities;
			result = await use(entities);
		});
	} finally {
		restoreDatabaseType(previousType);
	}
	return result as T;
}

function restoreDatabaseType(previousType: string | undefined): void {
	if (previousType === undefined) {
		delete process.env.DB_TYPE;
		return;
	}
	process.env.DB_TYPE = previousType;
}

const SYNCHRONIZATION_TIMEOUT = 600_000;

const postgresUrl = process.env.GAUZY_MIGRATION_TEST_POSTGRES_URL;

const mysqlUrl = process.env.GAUZY_MIGRATION_TEST_MYSQL_URL;

/** `describe` when the condition holds, `describe.skip` otherwise. */
function describeWhen(condition: boolean): jest.Describe {
	if (condition) {
		return describe;
	}
	return describe.skip;
}

/** A unique rule as a database holds it. */
interface HeldRule {
	name: string;
	columns: string[];
	condition?: string;
}

/** A unique index a database holds, with the statement that would create it again. */
interface HeldUniqueIndex extends HeldRule {
	definition: string;
}

type RunQuery = (sql: string, parameters?: unknown[]) => Promise<unknown>;

/**
 * A condition compared without identifier quotes, parentheses, type casts or repeated spaces, which each database
 * writes its way: PostgreSQL reads `"source" <> 'DESKTOP'` back as `(source)::text <> 'DESKTOP'::text`.
 */
function comparableCondition(condition: string | undefined | null): string | undefined {
	const normalized = normalizedCondition(condition ?? undefined);
	const withoutCasts = normalized?.replace(/::[a-z]+(?: varying)?/g, '');
	return withoutCasts?.replace(/[()]/g, '');
}

function ruleOf(index: HeldUniqueIndex): HeldRule {
	return { name: index.name, columns: index.columns, condition: index.condition };
}

function byName(first: HeldRule, second: HeldRule): number {
	return first.name.localeCompare(second.name);
}

/** The unique rules synchronization creates for `entity` on a database without its table. */
function synchronizedRules(entity: EntityClass): HeldRule[] {
	const synchronized = declaredUniqueIndexes(entity).filter((index) => index.synchronize !== false);
	return synchronized.map((index) => ({
		name: String(index.name),
		columns: index.columns as string[],
		condition: comparableCondition(index.where)
	}));
}

/** The unique indexes a SQLite database holds on `table`, the ones behind a constraint aside. */
async function sqliteUniqueIndexes(query: RunQuery, table: string): Promise<HeldUniqueIndex[]> {
	const rows = (await query(`SELECT "name", "sql" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = ?`, [
		table
	])) as { name: string; sql: string | null }[];
	const indexes: HeldUniqueIndex[] = [];
	for (const row of rows) {
		const definition = row.sql ?? '';
		const isUniqueIndex = definition.startsWith('CREATE UNIQUE INDEX');
		if (!isUniqueIndex) {
			continue;
		}
		const keyColumns = (await query(`PRAGMA index_info("${row.name}")`)) as { name: string | null }[];
		indexes.push({
			name: row.name,
			columns: keyColumns.map((column) => String(column.name)),
			condition: comparableCondition(conditionOf(definition)),
			definition
		});
	}
	return indexes.sort(byName);
}

const POSTGRES_UNIQUE_INDEXES = `
	SELECT "index"."relname" AS "name",
		pg_get_indexdef("entry"."indexrelid") AS "definition",
		pg_get_expr("entry"."indpred", "entry"."indrelid") AS "condition",
		ARRAY(
			SELECT "attribute"."attname"::text
			FROM unnest("entry"."indkey"::int2[]) WITH ORDINALITY AS "key"("number", "position")
			JOIN "pg_attribute" "attribute"
				ON "attribute"."attrelid" = "entry"."indrelid" AND "attribute"."attnum" = "key"."number"
			ORDER BY "key"."position"
		) AS "columns"
	FROM "pg_index" "entry"
	JOIN "pg_class" "index" ON "index"."oid" = "entry"."indexrelid"
	JOIN "pg_class" "table" ON "table"."oid" = "entry"."indrelid"
	WHERE "table"."relname" = $1
		AND "table"."relnamespace" = current_schema()::regnamespace
		AND "entry"."indisunique"
		AND NOT EXISTS (SELECT 1 FROM "pg_constraint" WHERE "pg_constraint"."conindid" = "entry"."indexrelid")`;

/** The unique indexes a PostgreSQL database holds on `table`, the ones behind a constraint aside. */
async function postgresUniqueIndexes(query: RunQuery, table: string): Promise<HeldUniqueIndex[]> {
	const rows = (await query(POSTGRES_UNIQUE_INDEXES, [table])) as {
		name: string;
		definition: string;
		condition: string | null;
		columns: string[];
	}[];
	const indexes = rows.map((row) => ({
		name: row.name,
		columns: row.columns,
		condition: comparableCondition(row.condition),
		definition: row.definition
	}));
	return indexes.sort(byName);
}

/** Puts the unique indexes the migrations create in place of those `table` holds, as on a database they built. */
async function installMigratedIndexes(
	query: RunQuery,
	held: HeldUniqueIndex[],
	migrated: Map<string, MigratedUniqueIndex>
): Promise<void> {
	for (const index of held) {
		await query(`DROP INDEX "${index.name}"`);
	}
	for (const index of migrated.values()) {
		await query(String(index.statement));
	}
}

/** A generated column as MySQL holds it. */
interface HeldKeyColumn {
	name: string;
	type: string;
	expression: string;
	storage: string;
}

/** The unique rules and the generated key columns a MySQL database holds on a table. */
interface HeldMysqlTable {
	rules: HeldRule[];
	keyColumns: HeldKeyColumn[];
}

const MYSQL_UNIQUE_INDEXES = `
	SELECT \`INDEX_NAME\` AS \`name\`, GROUP_CONCAT(\`COLUMN_NAME\` ORDER BY \`SEQ_IN_INDEX\`) AS \`columns\`
	FROM \`information_schema\`.\`STATISTICS\`
	WHERE \`TABLE_SCHEMA\` = DATABASE() AND \`TABLE_NAME\` = ? AND \`NON_UNIQUE\` = 0 AND \`INDEX_NAME\` <> 'PRIMARY'
	GROUP BY \`INDEX_NAME\`
	ORDER BY \`INDEX_NAME\``;

const MYSQL_GENERATED_COLUMNS = `
	SELECT \`COLUMN_NAME\` AS \`name\`, \`COLUMN_TYPE\` AS \`type\`, \`GENERATION_EXPRESSION\` AS \`expression\`,
		\`EXTRA\` AS \`storage\`
	FROM \`information_schema\`.\`COLUMNS\`
	WHERE \`TABLE_SCHEMA\` = DATABASE() AND \`TABLE_NAME\` = ? AND \`GENERATION_EXPRESSION\` <> ''
	ORDER BY \`COLUMN_NAME\``;

/** The unique rules and the key columns a MySQL database holds on `table`, each key column as MySQL rewrote it. */
async function mysqlHeld(query: RunQuery, table: string): Promise<HeldMysqlTable> {
	const indexes = (await query(MYSQL_UNIQUE_INDEXES, [table])) as { name: string; columns: string }[];
	const keyColumns = (await query(MYSQL_GENERATED_COLUMNS, [table])) as HeldKeyColumn[];
	return {
		rules: indexes.map((index) => ({ name: index.name, columns: index.columns.split(',') })),
		keyColumns: keyColumns.map(({ name, type, expression, storage }) => ({ name, type, expression, storage }))
	};
}

const MYSQL_FOREIGN_KEYS_ON = `
	SELECT \`CONSTRAINT_NAME\` AS \`name\`
	FROM \`information_schema\`.\`KEY_COLUMN_USAGE\`
	WHERE \`TABLE_SCHEMA\` = DATABASE() AND \`TABLE_NAME\` = ? AND \`COLUMN_NAME\` = ?
		AND \`REFERENCED_TABLE_NAME\` IS NOT NULL`;

/**
 * Rebuilds the key columns and the unique rules of `table` as its migrations create them, in one statement because
 * MySQL refuses to drop on its own the index a foreign key uses, and forgets TypeORM's record of the key columns, which
 * a database the migrations built has none of. Such a database has no foreign key either on a scope column a stored key
 * column folds, which MySQL refuses beside it: the ones synchronization added are dropped first.
 */
async function installMigratedKeyColumnsAndRules(query: RunQuery, table: MigratedTable): Promise<void> {
	const statements = await recordedStatements('mysql', table.migrations);
	const rules = migratedUniqueIndexes(statements, table.table);
	const keyColumns = generatedColumns(statements, table.table);
	for (const definition of keyColumns) {
		await dropForeignKeysOnFoldedScope(query, table.table, definition.split(' ')[0]);
	}
	const held = await mysqlHeld(query, table.table);
	const droppedRules = held.rules.filter((rule) => rules.has(rule.name));
	const changes = [
		...droppedRules.map((rule) => `DROP INDEX ${quotedName(rule.name)}`),
		...held.keyColumns.map((column) => `DROP COLUMN ${quotedName(column.name)}`),
		...keyColumns.map((definition) => `ADD ${quotedColumnDefinition(definition)}`),
		...[...rules].map(([name, rule]) => `ADD UNIQUE INDEX ${quotedName(name)} (${keyPartList(rule.keyParts)})`)
	];
	await query(`ALTER TABLE ${quotedName(table.table)} ${changes.join(', ')}`);
	await forgetRecordedKeyColumns(query, table.table);
}

const MYSQL_METADATA_TABLE = `
	SELECT 1 FROM \`information_schema\`.\`TABLES\`
	WHERE \`TABLE_SCHEMA\` = DATABASE() AND \`TABLE_NAME\` = 'typeorm_metadata'`;

/** Drops TypeORM's record of the key columns of `table`, which TypeORM keeps only once it created a generated column. */
async function forgetRecordedKeyColumns(query: RunQuery, table: string): Promise<void> {
	const metadataTables = (await query(MYSQL_METADATA_TABLE)) as unknown[];
	if (metadataTables.length === 0) {
		return;
	}
	await query(`DELETE FROM \`typeorm_metadata\` WHERE \`type\` = 'GENERATED_COLUMN' AND \`table\` = ?`, [table]);
}

async function dropForeignKeysOnFoldedScope(query: RunQuery, table: string, keyColumn: string): Promise<void> {
	const scopeColumn = FOLDED_SCOPE_KEYS.get(keyColumn);
	if (scopeColumn === undefined) {
		return;
	}
	const foreignKeys = (await query(MYSQL_FOREIGN_KEYS_ON, [table, scopeColumn])) as { name: string }[];
	for (const foreignKey of foreignKeys) {
		await query(`ALTER TABLE ${quotedName(table)} DROP FOREIGN KEY ${quotedName(foreignKey.name)}`);
	}
}

/** What synchronization holds of what the migrations built on MySQL: a key column folding a scope is virtual. */
function asSynchronized(held: HeldMysqlTable | undefined): HeldMysqlTable {
	const rules = held?.rules ?? [];
	const keyColumns = held?.keyColumns ?? [];
	return { rules, keyColumns: keyColumns.map(asMappedKeyColumn) };
}

function asMappedKeyColumn(column: HeldKeyColumn): HeldKeyColumn {
	if (!isFoldedScopeKey(column.name)) {
		return column;
	}
	return { ...column, storage: 'VIRTUAL GENERATED' };
}

function keyPartList(keyParts: string[]): string {
	return keyParts.map(quotedName).join(', ');
}

/** A column definition `generatedColumns` writes, its name quoted. */
function quotedColumnDefinition(definition: string): string {
	const [name, ...rest] = definition.split(' ');
	return `${quotedName(name)} ${rest.join(' ')}`;
}

function quotedName(name: string): string {
	return `\`${name}\``;
}

/**
 * Leaves out of synchronization every table but those of `TABLES` and the ones their foreign keys reference, in turn.
 * Synchronizing every core table fails on MySQL whatever this spec tests: `organization_sprint_task_history` indexes
 * a TEXT column, which MySQL refuses without a key length.
 */
function synchronizeOnlyWhatTablesNeed(dataSource: DataSource): void {
	const kept = new Set<EntityMetadata>();
	const pending = TABLES.map((table) => dataSource.getMetadata(table.table));
	let metadata = pending.pop();
	while (metadata) {
		if (!kept.has(metadata)) {
			kept.add(metadata);
			pending.push(...metadata.foreignKeys.map((foreignKey) => foreignKey.referencedEntityMetadata));
		}
		metadata = pending.pop();
	}
	for (const entity of dataSource.entityMetadatas) {
		if (!kept.has(entity)) {
			entity.synchronize = false;
		}
	}
}

/** The connection options `GAUZY_MIGRATION_TEST_MYSQL_URL` names, without a database. */
function mysqlServer() {
	const url = new URL(String(mysqlUrl));
	return {
		host: url.hostname,
		port: Number(url.port || 3306),
		username: decodeURIComponent(url.username),
		password: decodeURIComponent(url.password)
	};
}

/** A database on the MySQL server `GAUZY_MIGRATION_TEST_MYSQL_URL` names, dropped only by the run that created it. */
class MysqlThrowaway {
	readonly name = `gauzy_sync_${randomBytes(6).toString('hex')}`;

	private server: DataSource | undefined;

	private created = false;

	async create(): Promise<void> {
		this.server = new DataSource({ type: 'mysql', ...mysqlServer(), logging: false });
		await this.server.initialize();
		await this.server.query(`CREATE DATABASE \`${this.name}\``);
		this.created = true;
	}

	async drop(): Promise<void> {
		if (!this.server?.isInitialized) {
			return;
		}
		if (this.created) {
			await this.server.query(`DROP DATABASE IF EXISTS \`${this.name}\``);
		}
		await this.server.destroy();
	}
}

/** What `DataSource.initialize` builds before it connects, so the metadata is there without a server. */
interface MetadataBuilder {
	buildMetadatas(): Promise<void>;
}

/** The statements TypeORM runs to create the table of `metadata`, recorded without a server. */
async function createdStatements(dataSource: DataSource, metadata: EntityMetadata): Promise<string[]> {
	const runner = dataSource.createQueryRunner();
	runner.enableSqlMemory();
	await runner.createTable(Table.create(metadata, dataSource.driver), false, false);
	return runner.getMemorySql().upQueries.map((statement) => statement.query);
}

/** The name of each generated column `generatedColumns` writes. */
function namesOf(generated: string[]): string[] {
	return generated.map((column) => column.split(' ')[0]);
}

describe('the unique rules the migrations create, under schema synchronization', () => {
	beforeAll(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterAll(() => {
		jest.restoreAllMocks();
	});

	describe.each(TABLES)('$table', (table) => {
		it('declares on PostgreSQL and MySQL every unique rule the migrations create, and on SQLite those it synchronizes', async () => {
			const onPostgres = await migratedUniqueIndexesOn('postgres', table);
			const onSqlite = await migratedUniqueIndexesOn('better-sqlite3', table);
			const onMysql = await migratedUniqueIndexesOn('mysql', table);
			const declaredOnPostgres = declaredUniqueIndexes(await entityOn('postgres', table));
			const declaredOnSqlite = declaredUniqueIndexes(await entityOn('better-sqlite3', table));
			const declaredOnMysql = declaredUniqueIndexes(await entityOn('mysql', table));

			expect({
				postgres: declaredOnPostgres.map((index) => index.name),
				sqlite: declaredOnSqlite.map((index) => index.name),
				mysql: declaredOnMysql.map((index) => index.name)
			}).toEqual({
				postgres: sortedNames(onPostgres),
				sqlite: sortedNames(synchronizedOnSqlite(table, onSqlite)),
				mysql: sortedNames(onMysql)
			});
		});

		it('declares every unique rule on the columns its migration indexes, a folded part read as its column', async () => {
			for (const type of DATABASE_TYPES) {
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

		it('declares every unique rule with the condition its migration writes, none on MySQL', async () => {
			for (const type of DATABASE_TYPES) {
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

		it('leaves each folded rule to its migration on PostgreSQL, unless the table synchronizes it', async () => {
			const migrated = migratedUniqueIndexes(await recordedStatements('postgres', table.migrations), table.table);

			for (const index of declaredUniqueIndexes(await entityOn('postgres', table))) {
				const folded = isFolded(migrated.get(String(index.name))?.keyParts ?? []);
				const leftToMigration = folded && !table.synchronizesFoldedRules;
				const synchronized = index.synchronize !== false;
				expect({ name: index.name, folded, synchronized }).toEqual({
					name: index.name,
					folded,
					synchronized: !leftToMigration
				});
			}
		});

		it('synchronizes every rule it declares on SQLite and MySQL', async () => {
			for (const type of ['better-sqlite3', 'mysql']) {
				for (const index of declaredUniqueIndexes(await entityOn(type, table))) {
					const synchronized = index.synchronize !== false;
					expect({ type, name: index.name, synchronized }).toEqual({
						type,
						name: index.name,
						synchronized: true
					});
				}
			}
		});

		it('maps on MySQL the generated key columns its migrations create, computed as they compute them, a folded scope virtual', async () => {
			const statements = await recordedStatements('mysql', table.migrations);
			const migrated = generatedColumns(statements, table.table);

			for (const type of DATABASE_TYPES) {
				const declared = declaredGeneratedColumns(await entityOn(type, table));
				expect({ type, declared }).toEqual({ type, declared: keyColumnsOn(type, migrated) });
			}
		});

		it('synchronizes the table on every database', async () => {
			for (const type of DATABASE_TYPES) {
				const synchronized = isSynchronized(await entityOn(type, table));
				expect({ type, synchronized }).toEqual({ type, synchronized: true });
			}
		});

		it('creates only columns the entity maps', async () => {
			for (const type of DATABASE_TYPES) {
				const mapped = mappedColumns(await entityOn(type, table));
				const statements = await recordedStatements(type, table.migrations);
				const unmapped = migratedColumns(statements, table.table).filter((column) => !mapped.includes(column));
				expect({ type, unmapped }).toEqual({ type, unmapped: [] });
			}
		});
	});

	describe('a SQLite database schema synchronization builds', () => {
		let dataSource: DataSource;
		let query: RunQuery;

		beforeAll(async () => {
			dataSource = await withModulesOn('better-sqlite3', async (entities) => {
				const source = new DataSource({
					type: 'better-sqlite3',
					database: ':memory:',
					entities,
					synchronize: true,
					logging: false
				});
				await source.initialize();
				return source;
			});
			query = (sql, parameters) => dataSource.query(sql, parameters);
		}, SYNCHRONIZATION_TIMEOUT);

		afterAll(async () => {
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
		}, SYNCHRONIZATION_TIMEOUT);

		it('gets every unique rule declared on SQLite', async () => {
			for (const table of TABLES) {
				const held = await sqliteUniqueIndexes(query, table.table);
				const declared = synchronizedRules(await entityOn('better-sqlite3', table));
				expect({ table: table.table, rules: held.map(ruleOf) }).toEqual({
					table: table.table,
					rules: declared
				});
			}
		});

		it(
			'keeps, once the migrations built the rules, each one without a folded part as its migration wrote it, and rebuilds a folded one it declares',
			async () => {
				const migratedHeld = new Map<string, HeldUniqueIndex[]>();
				const plainRules = new Map<string, string[]>();
				for (const table of TABLES) {
					const migrated = await migratedUniqueIndexesOn('better-sqlite3', table);
					await installMigratedIndexes(query, await sqliteUniqueIndexes(query, table.table), migrated);
					const plain = sortedNames(withoutFoldedParts(migrated));
					const held = await sqliteUniqueIndexes(query, table.table);
					plainRules.set(table.table, plain);
					migratedHeld.set(
						table.table,
						held.filter((index) => plain.includes(index.name))
					);
				}

				await dataSource.synchronize();

				for (const table of TABLES) {
					const plain = plainRules.get(table.table) ?? [];
					const held = await sqliteUniqueIndexes(query, table.table);
					const declared = synchronizedRules(await entityOn('better-sqlite3', table));
					expect({
						table: table.table,
						kept: held.filter((index) => plain.includes(index.name)),
						rebuilt: held.filter((index) => !plain.includes(index.name)).map(ruleOf)
					}).toEqual({
						table: table.table,
						kept: migratedHeld.get(table.table),
						rebuilt: declared.filter((rule) => !plain.includes(rule.name))
					});
				}
			},
			SYNCHRONIZATION_TIMEOUT
		);
	});

	describeWhen(!!postgresUrl)('a PostgreSQL database schema synchronization builds', () => {
		let dataSource: DataSource;
		let runner: QueryRunner;
		let releaseRunner: () => Promise<void>;
		let query: RunQuery;

		beforeAll(async () => {
			dataSource = await withModulesOn('postgres', async (entities) => {
				const source = new MigrationLockingDataSource({
					type: 'postgres',
					url: postgresUrl,
					entities,
					installExtensions: false,
					uuidExtension: 'pgcrypto',
					migrationsTransactionMode: 'none',
					logging: false
				});
				await source.initialize();
				return source;
			});
			runner = dataSource.createQueryRunner();
			releaseRunner = runner.release.bind(runner);
			await runner.startTransaction();
			// Synchronization runs on this runner, inside the transaction rolled back at the end.
			runner.release = async () => undefined;
			dataSource.createQueryRunner = () => runner;
			query = (sql, parameters) => runner.query(sql, parameters);
			await dataSource.synchronize();
		}, SYNCHRONIZATION_TIMEOUT);

		afterAll(async () => {
			if (runner?.isTransactionActive) {
				await runner.rollbackTransaction();
			}
			await releaseRunner?.();
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
		}, SYNCHRONIZATION_TIMEOUT);

		it('gets every unique rule synchronized on PostgreSQL', async () => {
			for (const table of TABLES) {
				const held = await postgresUniqueIndexes(query, table.table);
				const declared = synchronizedRules(await entityOn('postgres', table));
				expect({ table: table.table, rules: held.map(ruleOf) }).toEqual({
					table: table.table,
					rules: declared
				});
			}
		});

		it(
			'keeps, once the migrations built the rules, every one as its migration wrote it',
			async () => {
				const migratedHeld = new Map<string, HeldUniqueIndex[]>();
				for (const table of TABLES) {
					const migrated = await migratedUniqueIndexesOn('postgres', table);
					await installMigratedIndexes(query, await postgresUniqueIndexes(query, table.table), migrated);
					migratedHeld.set(table.table, await postgresUniqueIndexes(query, table.table));
				}

				await dataSource.synchronize();

				for (const table of TABLES) {
					const held = await postgresUniqueIndexes(query, table.table);
					expect({ table: table.table, held }).toEqual({
						table: table.table,
						held: migratedHeld.get(table.table)
					});
				}
			},
			SYNCHRONIZATION_TIMEOUT
		);
	});

	describeWhen(!!mysqlUrl)('a MySQL database schema synchronization builds', () => {
		const database = new MysqlThrowaway();
		let dataSource: DataSource;
		let query: RunQuery;
		/** Each table as synchronization builds it on a new database. */
		const built = new Map<string, HeldMysqlTable>();
		/** Each table once the migrations' key columns and rules replace what synchronization built. */
		const migratedHeld = new Map<string, HeldMysqlTable>();

		beforeAll(async () => {
			await database.create();
			dataSource = await withModulesOn('mysql', async (entities) => {
				const source = new MigrationLockingDataSource({
					type: 'mysql',
					...mysqlServer(),
					database: database.name,
					entities,
					logging: false
				});
				await source.initialize();
				return source;
			});
			query = (sql, parameters) => dataSource.query(sql, parameters);
			synchronizeOnlyWhatTablesNeed(dataSource);
			await dataSource.synchronize();
			for (const table of TABLES) {
				built.set(table.table, await mysqlHeld(query, table.table));
			}
			for (const table of TABLES) {
				await installMigratedKeyColumnsAndRules(query, table);
				migratedHeld.set(table.table, await mysqlHeld(query, table.table));
			}
		}, SYNCHRONIZATION_TIMEOUT);

		afterAll(async () => {
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			await database.drop();
		}, SYNCHRONIZATION_TIMEOUT);

		it(
			'gets every unique rule and key column as the migrations create them, a folded scope virtual',
			async () => {
				for (const table of TABLES) {
					expect({ table: table.table, held: built.get(table.table) }).toEqual({
						table: table.table,
						held: asSynchronized(migratedHeld.get(table.table))
					});
				}
			},
			SYNCHRONIZATION_TIMEOUT
		);

		it(
			'keeps, once the migrations built them, every unique rule and key column, a folded scope made virtual, with nothing left to change',
			async () => {
				await dataSource.synchronize();

				const pending = await withKeyColumnGenerations(dataSource, () =>
					dataSource.driver.createSchemaBuilder().log()
				);
				for (const table of TABLES) {
					const changes = pending.upQueries.filter((change) =>
						change.query.includes(quotedName(table.table))
					);
					expect({
						table: table.table,
						held: await mysqlHeld(query, table.table),
						changes: changes.map((change) => change.query)
					}).toEqual({
						table: table.table,
						held: asSynchronized(migratedHeld.get(table.table)),
						changes: []
					});
				}
			},
			SYNCHRONIZATION_TIMEOUT
		);
	});

	describeWhen(!!mysqlUrl)('a MySQL migration generated for an empty database', () => {
		const database = new MysqlThrowaway();
		let dataSource: DataSource;

		beforeAll(async () => {
			await database.create();
			dataSource = await withModulesOn('mysql', async (entities) => {
				const source = new MigrationLockingDataSource({
					type: 'mysql',
					...mysqlServer(),
					database: database.name,
					entities,
					logging: false
				});
				await source.initialize();
				return source;
			});
			synchronizeOnlyWhatTablesNeed(dataSource);
		}, SYNCHRONIZATION_TIMEOUT);

		afterAll(async () => {
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
			await database.drop();
		}, SYNCHRONIZATION_TIMEOUT);

		it(
			'runs to the end, creating the metadata table where it records the key columns, with nothing left to change',
			async () => {
				const generated = await migrationStatements(dataSource);
				let failure: string | undefined;
				for (const statement of generated.upQueries) {
					try {
						await dataSource.query(statement.query, statement.parameters);
					} catch (error) {
						failure = `${statement.query.slice(0, 120)}: ${String(error)}`;
						break;
					}
				}
				expect(failure).toBeUndefined();

				const left = await migrationStatements(dataSource);
				const tables = [...TABLES.map((table) => table.table), dataSource.metadataTableName];
				const changes = left.upQueries.filter((change) =>
					tables.some((table) => change.query.includes(quotedName(table)))
				);
				expect(changes.map((change) => change.query)).toEqual([]);
			},
			SYNCHRONIZATION_TIMEOUT
		);
	});

	describe('the MySQL tables schema synchronization creates, recorded without a server', () => {
		it(
			'creates each table with the unique rules and the key columns its migrations create',
			async () => {
				const dataSource = await withModulesOn('mysql', async (entities) => {
					const source = new DataSource({ type: 'mysql', database: 'synchronized', entities });
					await (source as unknown as MetadataBuilder).buildMetadatas();
					return source;
				});

				for (const table of TABLES) {
					const metadata = dataSource.getMetadata(table.table);
					const created = await createdStatements(dataSource, metadata);
					const migrated = await recordedStatements('mysql', table.migrations);
					expect({
						table: table.table,
						synchronized: metadata.synchronize,
						rules: keyPartsByName(migratedUniqueIndexes(created, table.table)),
						keyColumns: generatedColumns(created, table.table)
					}).toEqual({
						table: table.table,
						synchronized: true,
						rules: keyPartsByName(migratedUniqueIndexes(migrated, table.table)),
						keyColumns: keyColumnsOn('mysql', generatedColumns(migrated, table.table))
					});
				}
			},
			SYNCHRONIZATION_TIMEOUT
		);

		it(
			'reads no key column back after a write, and still builds every key column when it synchronizes',
			async () => {
				const dataSource = await withModulesOn('mysql', async (entities) => {
					const source = new MigrationLockingDataSource({
						type: 'mysql',
						database: 'synchronized',
						entities
					});
					await (source as unknown as MetadataBuilder).buildMetadatas();
					return source;
				});

				for (const table of TABLES) {
					const metadata = dataSource.getMetadata(table.table);
					const migrated = await recordedStatements('mysql', table.migrations);
					const keyColumns = namesOf(generatedColumns(migrated, table.table));
					const readBack = metadata.getInsertionReturningColumns().map((column) => column.databaseName);
					const built = await withKeyColumnGenerations(dataSource, () =>
						createdStatements(dataSource, metadata)
					);
					const generatedAfterTheBuild = metadata.columns.filter(
						(column) => column.generatedType !== undefined
					);
					expect({
						table: table.table,
						keyColumnsReadBack: readBack.filter((column) => keyColumns.includes(column)),
						built: generatedColumns(built, table.table),
						generatedAfterTheBuild: generatedAfterTheBuild.length
					}).toEqual({
						table: table.table,
						keyColumnsReadBack: [],
						built: keyColumnsOn('mysql', generatedColumns(migrated, table.table)),
						generatedAfterTheBuild: 0
					});
				}
			},
			SYNCHRONIZATION_TIMEOUT
		);
	});
});
