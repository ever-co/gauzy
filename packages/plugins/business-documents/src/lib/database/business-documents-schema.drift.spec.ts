import type { EntityProperty } from '@mikro-orm/core';
import type { EntityMetadata, Table } from 'typeorm';
import { DATABASE_TIMEOUT, IEngineDatabase, openEngineDatabase } from '../testing/engine-database';

/**
 * The twelve entities of the engine, as each ORM maps them in the running application, against the tables the plugin's
 * migrations create. A column, an index or a reference that only one side has fails here.
 *
 * What differs on purpose, as it does for other tables made with the platform's migration helpers:
 *
 * - the names of the indexes and keys, which the helpers choose;
 * - the accounts that created, updated and deleted a row, which have no index and no foreign key;
 * - what an update of an organization's id does to its rows: that id never changes.
 */
const WITHOUT_INDEX_AND_KEY = ['createdByUserId', 'updatedByUserId', 'deletedByUserId'];

/** What one side says about each table, by table name. */
type ByTable = Record<string, string[]>;

describe('the tables of the engine', () => {
	let database: IEngineDatabase;
	let mappings: EntityMetadata[];
	let tables: Table[];

	beforeAll(async () => {
		database = await openEngineDatabase();
		const { entityMetadatas } = database.dataSource;
		mappings = entityMetadatas.filter((mapping) => mapping.tableName.startsWith('business_document'));
		const queryRunner = database.dataSource.createQueryRunner();
		tables = await queryRunner.getTables(mappings.map((mapping) => mapping.tableName));
		await queryRunner.release();
	}, DATABASE_TIMEOUT);

	afterAll(() => database?.close());

	const ofMappings = (describeMapping: (mapping: EntityMetadata) => string[]): ByTable =>
		Object.fromEntries(mappings.map((mapping) => [mapping.tableName, describeMapping(mapping).sort()]));

	const ofTables = (describeTable: (table: Table) => string[]): ByTable =>
		Object.fromEntries(tables.map((table) => [table.name, describeTable(table).sort()]));

	it('are the twelve the entities map', () => {
		expect(mappings).toHaveLength(12);
		expect(tables).toHaveLength(12);
	});

	it('have the columns TypeORM maps, each with its type, length, default and nullability', () => {
		const { driver } = database.dataSource;
		const changed = tables.flatMap((table) => {
			const mapping = mappings.find((candidate) => candidate.tableName === table.name) as EntityMetadata;
			const columns = driver.findChangedColumns(table.columns, mapping.columns);
			return columns.map((column) => `${table.name}.${column.databaseName}`);
		});

		expect(ofTables((table) => table.columns.map((column) => column.name))).toEqual(
			ofMappings((mapping) => mapping.columns.map((column) => column.databaseName))
		);
		expect(changed).toEqual([]);
	});

	it('have the columns MikroORM maps, each with its nullability', () => {
		const describeColumn = (name: string, isNullable: boolean) => `${name}${isNullable ? ' null' : ''}`;
		const columnsOf = (properties: EntityProperty[]): string[] => {
			const columns = properties.flatMap(({ fieldNames, nullable }) =>
				(fieldNames ?? []).map((name) => describeColumn(name, Boolean(nullable)))
			);
			// A relation and the id beside it are two properties on one column.
			return [...new Set(columns)].sort();
		};
		const mapped = Object.values(database.mikroOrm.getMetadata().getAll())
			.filter((mapping) => mapping.tableName?.startsWith('business_document'))
			.map((mapping) => [mapping.tableName, columnsOf(mapping.props)]);

		expect(
			ofTables((table) => table.columns.map((column) => describeColumn(column.name, column.isNullable)))
		).toEqual(Object.fromEntries(mapped));
	});

	it('have the indexes and unique rules of the entities', () => {
		const describeIndex = (columns: string[], isUnique: boolean, where = '') =>
			`${isUnique ? 'unique ' : ''}${columns.join(', ')} ${where}`.trim();

		expect(
			ofTables((table) =>
				table.indices.map((index) => describeIndex(index.columnNames, index.isUnique, index.where))
			)
		).toEqual(
			ofMappings((mapping) =>
				mapping.indices
					.map((index) => ({ ...index, names: index.columns.map((column) => column.databaseName) }))
					.filter(({ names }) => !WITHOUT_INDEX_AND_KEY.includes(names.join()))
					.map(({ names, isUnique, where }) => describeIndex(names, isUnique, where))
			)
		);
	});

	it('have the references of the entities, each with what a delete does', () => {
		const describeKey = (
			key: { columnNames: string[]; referencedColumnNames: string[]; onDelete?: string },
			table: string
		) =>
			`${key.columnNames.join(', ')} -> ${table} (${key.referencedColumnNames.join(', ')}), on delete ${
				key.onDelete ?? 'NO ACTION'
			}`;

		expect(ofTables((table) => table.foreignKeys.map((key) => describeKey(key, key.referencedTableName)))).toEqual(
			ofMappings((mapping) =>
				mapping.foreignKeys
					.filter((key) => !WITHOUT_INDEX_AND_KEY.includes(key.columnNames.join()))
					.map((key) => describeKey(key, key.referencedEntityMetadata.tableName))
			)
		);
	});
});
