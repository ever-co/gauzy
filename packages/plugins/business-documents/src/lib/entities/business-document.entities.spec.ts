/**
 * The engine's entities as TypeORM and MikroORM read their decorators, held against the tables the plugin's
 * migrations create: the same table, the same columns with the same nullability, the same references with their
 * delete rule, and the same indexes and unique rules. Each decimal column keeps the type of its migration and reads
 * back on SQLite as the decimal string it saved.
 *
 * `@gauzy/core` is its real entity decorators, numeric and decimal string transformers and migration helpers here;
 * the base entity and the repository base are plain classes, because the barrel boots the whole application. So
 * each entity reads as its own columns, without the tenant and organization columns of its base.
 */
jest.mock('@gauzy/core', () => {
	class BaseEntity {}

	return {
		...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
		...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
		ColumnDecimalStringTransformerPipe: jest.requireActual(
			'@gauzy/core/src/lib/shared/pipes/column-decimal-string-transformer.pipe'
		).ColumnDecimalStringTransformerPipe,
		ColumnNumericTransformerPipe: jest.requireActual(
			'@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe'
		).ColumnNumericTransformerPipe,
		MikroOrmBaseEntityRepository: class {},
		TenantOrganizationBaseEntity: BaseEntity
	};
});

import 'reflect-metadata';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import {
	EntityProperty,
	Entity as MikroOrmEntity,
	MetadataStorage,
	MikroORM,
	PrimaryKey,
	Property,
	ReferenceKind
} from '@mikro-orm/core';
import { validate } from 'class-validator';
import { Column, ColumnOptions, DataSource, Entity, getMetadataArgsStorage, PrimaryColumn } from 'typeorm';
import { DecimalString, RECURRENCE_LAST_DAY_OF_MONTH } from '@gauzy/contracts';
import { IBusinessDocumentTableSpec, tableIndexes } from '../database/business-document-tables';
import {
	BUSINESS_DOCUMENT_LINE_ROLLUP_TABLE,
	BUSINESS_DOCUMENT_LINE_TABLE,
	BUSINESS_DOCUMENT_LINK_TABLE,
	BUSINESS_DOCUMENT_TABLE
} from '../database/migrations/1791000070100-CreateBusinessDocumentIndexTables';
import {
	BUSINESS_DOCUMENT_NUMBER_TABLE,
	BUSINESS_DOCUMENT_SERIES_TABLE
} from '../database/migrations/1791000070110-CreateBusinessDocumentNumberingTables';
import {
	BUSINESS_DOCUMENT_CHANGE_SET_TABLE,
	BUSINESS_DOCUMENT_TOLERANCE_TABLE,
	BUSINESS_DOCUMENT_TOTALS_TABLE
} from '../database/migrations/1791000070120-CreateBusinessDocumentControlTables';
import {
	BUSINESS_DOCUMENT_BULK_ITEM_TABLE,
	BUSINESS_DOCUMENT_RECURRENCE_RUN_TABLE,
	BUSINESS_DOCUMENT_RECURRENCE_TABLE
} from '../database/migrations/1791000070130-CreateBusinessDocumentAutomationTables';

type EntityClass = abstract new (...args: never[]) => object;

interface IIndexShape {
	columns: readonly string[];
	unique: boolean;
	where?: string;
}

/** A many-to-one as its decorator states it, before discovery turns `joinColumn` into `joinColumns`. */
type DecoratedProperty = EntityProperty & { joinColumn?: string };

/** The entity modules, loaded with the MikroORM half of every decorator on: it runs only under that ORM. */
async function loadEntities() {
	process.env['DB_ORM'] = 'mikro-orm';

	return import('./index');
}

const BASE_INDEX_SUFFIXES = ['_tenant', '_organization', '_is_active', '_is_archived'];

/** The table's own indexes as the migration creates them on PostgreSQL, the dialect with every rule written out. */
function migrationIndexes(table: IBusinessDocumentTableSpec): Record<string, IIndexShape> {
	const base = BASE_INDEX_SUFFIXES.map((suffix) => `IDX_${table.name}${suffix}`);
	const own = tableIndexes('postgres', table).filter((index) => !base.includes(index.name));
	return Object.fromEntries(
		own.map((index) => [
			index.name,
			{ columns: index.columns, unique: Boolean(index.unique), where: index.where?.postgres }
		])
	);
}

function migrationNullability(table: IBusinessDocumentTableSpec): Record<string, boolean> {
	return Object.fromEntries(table.columns.map((column) => [column.name, column.nullable === true]));
}

function migrationReferences(table: IBusinessDocumentTableSpec): Record<string, string> {
	return Object.fromEntries((table.foreignKeys ?? []).map((foreignKey) => [foreignKey.column, foreignKey.onDelete]));
}

function typeOrmTable(entity: EntityClass): string | undefined {
	return getMetadataArgsStorage().tables.find((table) => table.target === entity)?.name;
}

function typeOrmNullability(entity: EntityClass): Record<string, boolean> {
	const columns = getMetadataArgsStorage().columns.filter((column) => column.target === entity);
	return Object.fromEntries(columns.map((column) => [column.propertyName, column.options.nullable === true]));
}

function typeOrmReferences(entity: EntityClass): Record<string, unknown> {
	const relations = getMetadataArgsStorage().relations.filter((relation) => relation.target === entity);
	const manyToOne = relations.filter((relation) => relation.relationType === 'many-to-one');
	return Object.fromEntries(manyToOne.map((relation) => [`${relation.propertyName}Id`, relation.options.onDelete]));
}

function typeOrmIndexes(entity: EntityClass): Record<string, IIndexShape> {
	const indices = getMetadataArgsStorage().indices.filter((index) => index.target === entity);
	return Object.fromEntries(
		indices.map((index) => [
			String(index.name),
			{ columns: index.columns as string[], unique: Boolean(index.unique), where: index.where }
		])
	);
}

function mikroOrmMetadata(entity: EntityClass) {
	return MetadataStorage.getMetadataFromDecorator(entity as never);
}

function mikroOrmProperties(entity: EntityClass): DecoratedProperty[] {
	return Object.values(mikroOrmMetadata(entity).properties) as DecoratedProperty[];
}

/** A persisted scalar is a column; a many-to-one writes its join column. Each with whether it takes a null. */
function mikroOrmNullability(entity: EntityClass): Record<string, boolean> {
	const columns: Array<[string, boolean]> = [];
	for (const property of mikroOrmProperties(entity)) {
		const isPersistedScalar = property.kind === ReferenceKind.SCALAR && property.persist !== false;
		if (isPersistedScalar) {
			columns.push([property.name, property.nullable === true]);
		}
		if (property.kind === ReferenceKind.MANY_TO_ONE) {
			columns.push([String(property.joinColumn), property.nullable === true]);
		}
	}
	return Object.fromEntries(columns);
}

function mikroOrmReferences(entity: EntityClass): Record<string, string | undefined> {
	const manyToOne = mikroOrmProperties(entity).filter((property) => property.kind === ReferenceKind.MANY_TO_ONE);
	return Object.fromEntries(manyToOne.map((property) => [String(property.joinColumn), property.deleteRule]));
}

/**
 * Each index MikroORM declares, by name, with its columns. MikroORM keeps no predicate on an index and `@ColumnIndex`
 * hands it only the name and columns, so the predicate of the same declaration is the one TypeORM reads.
 */
function mikroOrmIndexColumns(entity: EntityClass): Record<string, string[]> {
	const indexes = mikroOrmMetadata(entity).indexes;
	return Object.fromEntries(indexes.map((index) => [String(index.name), [...(index.properties as string[])]]));
}

function indexColumns(indexes: Record<string, IIndexShape>): Record<string, readonly string[]> {
	return Object.fromEntries(Object.entries(indexes).map(([name, index]) => [name, index.columns]));
}

function mikroOrmUniques(entity: EntityClass): string[][] {
	return mikroOrmMetadata(entity).uniques.map((unique) => [...(unique.properties as string[])]);
}

function lowerCaseRules(references: Readonly<Record<string, string>>): Record<string, string> {
	return Object.fromEntries(Object.entries(references).map(([column, rule]) => [column, rule.toLowerCase()]));
}

/** A decimal column of the engine, with the type its migration gives it on PostgreSQL, `numeric(20,6)` for example. */
interface IDecimalColumn {
	readonly table: string;
	readonly entity: EntityClass;
	readonly property: string;
	readonly columnType: string;
}

/** A scalar as its decorator states it, before discovery turns `columnType` into `columnTypes`. */
type DecoratedScalar = EntityProperty & { columnType?: string };

type FixtureRow = Record<string, unknown>;

type FixtureClass = new () => FixtureRow;

const DECIMAL_COLUMN_TYPE = /^numeric\(\d+,\d+\)$/;

/** Per column type, a value with every digit the column holds; a JavaScript number keeps about fifteen of them. */
const WIDEST_DECIMALS: Readonly<Record<string, DecimalString>> = {
	'numeric(20,6)': '12345678901234.567891',
	'numeric(20,10)': '1234567890.1234567891',
	'numeric(9,4)': '12345.6789'
};

/** A value SQLite's own numeric columns keep exactly: they keep about fifteen significant digits. */
const SHORT_DECIMAL: DecimalString = '1234.5';

const DECIMAL_FIXTURE_TABLE = 'business_document_decimal_fixture';

function decimalColumnsOf(entity: EntityClass, table: IBusinessDocumentTableSpec): IDecimalColumn[] {
	const decimals = table.columns.filter((column) => DECIMAL_COLUMN_TYPE.test(column.type.postgres));
	return decimals.map((column) => ({
		table: table.name,
		entity,
		property: column.name,
		columnType: column.type.postgres
	}));
}

function decimalLabel(column: IDecimalColumn): string {
	return `${column.table}.${column.property}`;
}

function typeOrmColumnOptions(column: IDecimalColumn): ColumnOptions {
	const columns = getMetadataArgsStorage().columns;
	const mapped = columns.find((entry) => entry.target === column.entity && entry.propertyName === column.property);
	if (!mapped) {
		throw new Error(`TypeORM maps no ${decimalLabel(column)} column.`);
	}
	return mapped.options;
}

function mikroOrmScalar(column: IDecimalColumn): DecoratedScalar {
	const property = mikroOrmProperties(column.entity).find((entry) => entry.name === column.property);
	if (!property) {
		throw new Error(`MikroORM maps no ${decimalLabel(column)} column.`);
	}
	return property as DecoratedScalar;
}

function widestDecimal(column: IDecimalColumn): DecimalString {
	const value = WIDEST_DECIMALS[column.columnType];
	if (value === undefined) {
		throw new Error(`No widest decimal is listed for ${column.columnType}.`);
	}
	return value;
}

/** The fixture column on a text column, as PostgreSQL and MySQL hand a numeric column over. */
function textColumnOf(column: IDecimalColumn): string {
	return `text_${column.table}_${column.property}`;
}

/** The fixture column on the entity's own column type. */
function ownColumnOf(column: IDecimalColumn): string {
	return `own_${column.table}_${column.property}`;
}

/** Every digit a column holds on its text column, and a short decimal on its own column type. */
function decimalFixtureRow(columns: readonly IDecimalColumn[]): FixtureRow {
	const row: FixtureRow = { id: 'acme' };
	for (const column of columns) {
		row[textColumnOf(column)] = widestDecimal(column);
		row[ownColumnOf(column)] = SHORT_DECIMAL;
	}
	return row;
}

/** One table holding each decimal column twice, mapped with the options of the entity's own TypeORM column. */
function typeOrmDecimalFixture(columns: readonly IDecimalColumn[]): FixtureClass {
	class TypeOrmDecimalFixture {
		[column: string]: unknown;
	}
	PrimaryColumn({ type: 'varchar' })(TypeOrmDecimalFixture.prototype, 'id');
	for (const column of columns) {
		const options = typeOrmColumnOptions(column);
		Column({ type: 'text', transformer: options.transformer })(
			TypeOrmDecimalFixture.prototype,
			textColumnOf(column)
		);
		Column({ ...options })(TypeOrmDecimalFixture.prototype, ownColumnOf(column));
	}
	Entity(DECIMAL_FIXTURE_TABLE)(TypeOrmDecimalFixture);
	return TypeOrmDecimalFixture;
}

/** The same table, mapped with the type of the entity's own MikroORM property. */
function mikroOrmDecimalFixture(columns: readonly IDecimalColumn[]): FixtureClass {
	class MikroOrmDecimalFixture {
		[column: string]: unknown;
	}
	PrimaryKey({ type: 'string' })(MikroOrmDecimalFixture.prototype, 'id');
	for (const column of columns) {
		const scalar = mikroOrmScalar(column);
		Property({ type: scalar.type, columnType: 'text' })(MikroOrmDecimalFixture.prototype, textColumnOf(column));
		Property({
			type: scalar.type,
			columnType: scalar.columnType,
			nullable: scalar.nullable,
			default: scalar.default
		})(MikroOrmDecimalFixture.prototype, ownColumnOf(column));
	}
	MikroOrmEntity({ tableName: DECIMAL_FIXTURE_TABLE })(MikroOrmDecimalFixture);
	return MikroOrmDecimalFixture;
}

describe('the business document entities', () => {
	const previousOrm = process.env['DB_ORM'];
	let entities: Awaited<ReturnType<typeof loadEntities>>;
	let expected: Array<[string, EntityClass, IBusinessDocumentTableSpec]>;

	beforeAll(async () => {
		entities = await loadEntities();
		expected = [
			['BusinessDocument', entities.BusinessDocument, BUSINESS_DOCUMENT_TABLE],
			['BusinessDocumentLine', entities.BusinessDocumentLine, BUSINESS_DOCUMENT_LINE_TABLE],
			['BusinessDocumentLineRollup', entities.BusinessDocumentLineRollup, BUSINESS_DOCUMENT_LINE_ROLLUP_TABLE],
			['BusinessDocumentLink', entities.BusinessDocumentLink, BUSINESS_DOCUMENT_LINK_TABLE],
			['BusinessDocumentSeries', entities.BusinessDocumentSeries, BUSINESS_DOCUMENT_SERIES_TABLE],
			['BusinessDocumentNumber', entities.BusinessDocumentNumber, BUSINESS_DOCUMENT_NUMBER_TABLE],
			['BusinessDocumentTolerance', entities.BusinessDocumentTolerance, BUSINESS_DOCUMENT_TOLERANCE_TABLE],
			['BusinessDocumentChangeSet', entities.BusinessDocumentChangeSet, BUSINESS_DOCUMENT_CHANGE_SET_TABLE],
			['BusinessDocumentTotals', entities.BusinessDocumentTotals, BUSINESS_DOCUMENT_TOTALS_TABLE],
			['BusinessDocumentRecurrence', entities.BusinessDocumentRecurrence, BUSINESS_DOCUMENT_RECURRENCE_TABLE],
			[
				'BusinessDocumentRecurrenceRun',
				entities.BusinessDocumentRecurrenceRun,
				BUSINESS_DOCUMENT_RECURRENCE_RUN_TABLE
			],
			['BusinessDocumentBulkItem', entities.BusinessDocumentBulkItem, BUSINESS_DOCUMENT_BULK_ITEM_TABLE]
		];
	});

	afterAll(() => {
		if (previousOrm === undefined) {
			delete process.env['DB_ORM'];
			return;
		}
		process.env['DB_ORM'] = previousOrm;
	});

	it('maps each entity to its table on both ORMs', () => {
		for (const [name, entity, table] of expected) {
			expect({ name, typeOrm: typeOrmTable(entity) }).toEqual({ name, typeOrm: table.name });
			expect({ name, mikroOrm: mikroOrmMetadata(entity).tableName }).toEqual({ name, mikroOrm: table.name });
		}
	});

	it('maps the columns the migration creates on both ORMs, each nullable where the table is', () => {
		for (const [name, entity, table] of expected) {
			const columns = migrationNullability(table);
			expect({ name, typeOrm: typeOrmNullability(entity) }).toEqual({ name, typeOrm: columns });
			expect({ name, mikroOrm: mikroOrmNullability(entity) }).toEqual({ name, mikroOrm: columns });
		}
	});

	it('gives each reference the delete rule of its foreign key on both ORMs', () => {
		for (const [name, entity, table] of expected) {
			const references = migrationReferences(table);
			expect({ name, typeOrm: typeOrmReferences(entity) }).toEqual({ name, typeOrm: references });
			const mikroOrm = mikroOrmReferences(entity);
			expect({ name, mikroOrm }).toEqual({ name, mikroOrm: lowerCaseRules(references) });
		}
	});

	it('declares the indexes and unique rules of the migration, with the rows each rule holds for', () => {
		for (const [name, entity, table] of expected) {
			const indexes = migrationIndexes(table);
			expect({ name, typeOrm: typeOrmIndexes(entity) }).toEqual({ name, typeOrm: indexes });
			expect({ name, mikroOrm: mikroOrmIndexColumns(entity) }).toEqual({ name, mikroOrm: indexColumns(indexes) });
			const uniques = Object.values(indexes).filter((index) => index.unique);
			const uniqueColumns = uniques.map((index) => [...index.columns]);
			expect({ name, mikroOrm: mikroOrmUniques(entity) }).toEqual(
				expect.objectContaining({ name, mikroOrm: expect.arrayContaining(uniqueColumns) })
			);
			expect(mikroOrmUniques(entity)).toHaveLength(uniqueColumns.length);
		}
	});

	it('lists every entity of the barrel for the ORMs', () => {
		const listed = entities.BUSINESS_DOCUMENTS_ENTITIES.map((entity) => entity.name).sort();
		expect(listed).toEqual(expected.map(([name]) => name).sort());
	});

	/** The rules a recurrence's `dayOfMonth` fails; the other fields are left out, so only its own errors count. */
	async function dayOfMonthFailures(dayOfMonth: number | undefined): Promise<string[]> {
		const recurrence = Object.assign(new entities.BusinessDocumentRecurrence(), { dayOfMonth });
		const errors = await validate(recurrence);
		const dayOfMonthErrors = errors.filter((error) => error.property === 'dayOfMonth');
		return dayOfMonthErrors.flatMap((error) => Object.keys(error.constraints ?? {}));
	}

	it('takes 1 to 31 or the last day as the day of the month of a recurrence, and refuses 0 and 32', async () => {
		expect(await dayOfMonthFailures(undefined)).toEqual([]);
		expect(await dayOfMonthFailures(RECURRENCE_LAST_DAY_OF_MONTH)).toEqual([]);
		expect(await dayOfMonthFailures(1)).toEqual([]);
		expect(await dayOfMonthFailures(31)).toEqual([]);
		expect(await dayOfMonthFailures(0)).toEqual(['notEquals']);
		expect(await dayOfMonthFailures(32)).toEqual(['max']);
	});

	/**
	 * Amounts, quantities, rates and percents are decimal strings. PostgreSQL and MySQL hand a numeric column over as
	 * text, which the text columns of the fixture stand for; SQLite's own numeric columns keep about fifteen
	 * significant digits whatever the ORM does, so they hold a short decimal.
	 */
	describe('decimal columns', () => {
		let decimals: IDecimalColumn[];

		beforeAll(() => {
			decimals = expected.flatMap(([, entity, table]) => decimalColumnsOf(entity, table));
		});

		it('keeps the type, precision and scale the migration gives each decimal column, on both ORMs', () => {
			for (const column of decimals) {
				const label = decimalLabel(column);
				const options = typeOrmColumnOptions(column);
				const typeOrm = `${options.type}(${options.precision},${options.scale})`;
				expect({ label, typeOrm }).toEqual({ label, typeOrm: column.columnType });
				const mikroOrm = mikroOrmScalar(column).columnType;
				expect({ label, mikroOrm }).toEqual({ label, mikroOrm: column.columnType });
			}
		});

		describe('saved and read on SQLite through TypeORM', () => {
			let dataSource: DataSource;
			let fixture: FixtureClass;

			beforeAll(async () => {
				fixture = typeOrmDecimalFixture(decimals);
				dataSource = new DataSource({
					type: 'better-sqlite3',
					database: ':memory:',
					entities: [fixture],
					synchronize: true,
					logging: false
				});
				await dataSource.initialize();
			});

			afterAll(async () => {
				await dataSource?.destroy();
			});

			it('reads each decimal back as the string it saved, every digit kept', async () => {
				const repository = dataSource.getRepository(fixture);
				await repository.save(decimalFixtureRow(decimals));

				const loaded = await repository.findOneByOrFail({ id: 'acme' });

				expect(loaded).toMatchObject(decimalFixtureRow(decimals));
			});
		});

		describe('saved and read on SQLite through MikroORM', () => {
			let orm: MikroORM;
			let fixture: FixtureClass;

			beforeAll(async () => {
				fixture = mikroOrmDecimalFixture(decimals);
				orm = await MikroORM.init({
					driver: BetterSqliteDriver,
					dbName: ':memory:',
					entities: [fixture],
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false }
				});
				await orm.schema.createSchema();
			});

			afterAll(async () => {
				await orm?.close(true);
			});

			it('reads each decimal back as the string it saved, every digit kept', async () => {
				const em = orm.em.fork();
				em.persist(em.create(fixture, decimalFixtureRow(decimals)));
				await em.flush();
				em.clear();

				const loaded = await em.findOneOrFail(fixture, { id: 'acme' });

				expect(loaded).toMatchObject(decimalFixtureRow(decimals));
			});
		});
	});
});
