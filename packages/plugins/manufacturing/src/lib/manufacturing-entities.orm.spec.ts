import type { EntityMetadata as MikroOrmEntityMetadata } from '@mikro-orm/core';
import type { EntityMetadata as TypeOrmEntityMetadata } from 'typeorm';
import type { IManufacturingTable } from './database/manufacturing-tables';
import { BASE_COLUMNS } from './testing/table-columns';

/**
 * Both ORMs map every entity of the plugin onto the table its migration creates: the same table name, columns,
 * required columns, text lengths and decimal digits, and the same indexes and unique rules.
 *
 * Under `DB_ORM=mikro-orm` both ORMs run on one database whose tables the migrations created, so a mapping that names
 * another column stops a statement or the boot. The entities are decorated here by the platform's own decorators,
 * which register both ORMs' metadata.
 */

interface IMappedColumn {
	readonly name: string;
	readonly required: boolean;
	/** The length of a text, or the precision and the scale of a decimal. */
	readonly size?: string;
}

interface IMapping {
	readonly entity: string;
	readonly table: string;
	readonly columns: IMappedColumn[];
	/** Each index the entity declares, as its name, its columns and whether it is a unique or a live unique rule. */
	readonly indexes: string[];
	/** The relations to other tables of the plugin, with whether they may be empty. */
	readonly references: string[];
}

interface IMeasurement {
	readonly typeOrm: IMapping[];
	readonly mikroOrm: IMapping[];
	readonly tables: readonly IManufacturingTable[];
}

type EntityClass = new (...args: never[]) => object;

function byName(left: { name: string }, right: { name: string }): number {
	return left.name.localeCompare(right.name);
}

function mapped(name: string, required: boolean, size: string): IMappedColumn {
	if (size) {
		return { name, required, size };
	}
	return { name, required };
}

/** The size an ORM declares: the digits of a decimal, the length of anything else that has one. */
function sizeOf(declared: { length?: number | string; precision?: number | null; scale?: number }): string {
	if (declared.precision) {
		return `${declared.precision},${declared.scale}`;
	}
	return String(declared.length ?? '');
}

function described(name: string, columns: readonly string[], kind: string): string {
	return `${name} (${columns.join(', ')}) ${kind}`;
}

/** The own columns a migration creates, as both ORMs should map them. */
function migratedColumns(table: IManufacturingTable): IMappedColumn[] {
	const columns = table.columns.map((column) => {
		const size = /^(?:varchar|numeric)\(([\d,]+)\)$/.exec(column.type.sqlite)?.[1] ?? '';
		return mapped(column.name, column.nullable !== true, size);
	});
	return columns.sort(byName);
}

/** The own indexes a migration creates, as TypeORM should know them. */
function migratedIndexes(table: IManufacturingTable): string[] {
	const indexes = (table.indexes ?? []).map((index) =>
		described(index.name, index.columns, index.unique ? 'unique' : 'plain')
	);
	const liveUniques = (table.liveUniques ?? []).map((unique) =>
		described(unique.name, unique.columns, 'unique "deletedAt" IS NULL')
	);
	return [...indexes, ...liveUniques].sort();
}

function typeOrmMapping(metadata: TypeOrmEntityMetadata): IMapping {
	const columns = metadata.columns.map((column) => mapped(column.databaseName, !column.isNullable, sizeOf(column)));
	const indexes = metadata.indices.map((index) => {
		const names = index.columns.map((column) => column.databaseName);
		const kind = [index.isUnique ? 'unique' : 'plain', index.where ?? ''].join(' ').trim();
		return described(index.name, names, kind);
	});
	const references = metadata.manyToOneRelations.map(
		(relation) =>
			`${relation.joinColumns[0].databaseName} -> ${relation.inverseEntityMetadata.tableName} ${relation.isNullable} ${relation.onDelete}`
	);
	return {
		entity: metadata.name,
		table: metadata.tableName,
		columns: columns.sort(byName),
		indexes: indexes.sort(),
		references: references.sort()
	};
}

/** MikroORM keeps a reference and its id as two properties of one column; the id says how the column is declared. */
function mikroOrmMapping(metadata: MikroOrmEntityMetadata): IMapping {
	const columns = new Map<string, IMappedColumn>();
	const properties = Object.values(metadata.properties);
	const references = properties.filter((property) => property.kind === 'm:1');
	const scalars = properties.filter((property) => property.kind === 'scalar');
	for (const property of [...references, ...scalars]) {
		// An id has the length of its type, not one the entity declares.
		const size = property.type === 'uuid' ? '' : sizeOf(property);
		for (const name of property.fieldNames ?? []) {
			columns.set(name, mapped(name, property.nullable !== true, size));
		}
	}
	// MikroORM moves an index declared on one property to that property.
	const indexes = [...metadata.indexes.map((index) => index.name), ...properties.map((property) => property.index)];
	return {
		entity: metadata.className,
		table: metadata.tableName,
		columns: [...columns.values()].sort(byName),
		indexes: indexes.filter((name) => typeof name === 'string').sort(),
		references: references
			.flatMap((property) => (property.fieldNames ?? []).map((name) => `${name} ${property.nullable === true}`))
			.sort()
	};
}

/** Runs a read of the entities as they are decorated for one ORM and database, and puts the environment back. */
async function decoratedFor<T>(environment: { DB_ORM: string; DB_TYPE: string }, read: () => Promise<T>): Promise<T> {
	const { DB_ORM, DB_TYPE } = process.env;
	Object.assign(process.env, environment);
	try {
		return await read();
	} finally {
		for (const [name, value] of Object.entries({ DB_ORM, DB_TYPE })) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
	}
}

/** The columns that hold ASCII only on MySQL: the ones the entities declare, and the ones the migration creates. */
async function measureMysqlAsciiColumns(): Promise<{ declared: string[]; migrated: string[] }> {
	const measured = { declared: [] as string[], migrated: [] as string[] };
	await jest.isolateModulesAsync(async () => {
		const { CORE_STAND_IN } = require('./testing/core-stand-in');
		jest.doMock('@gauzy/core', () => CORE_STAND_IN);
		const { MANUFACTURING_ENTITIES } = require('./manufacturing-entities');
		const { MANUFACTURING_TABLES } = require('./database/manufacturing-migrations');
		const { getMetadataArgsStorage } = require('typeorm') as typeof import('typeorm');
		const entities: EntityClass[] = MANUFACTURING_ENTITIES;
		const tables: IManufacturingTable[] = MANUFACTURING_TABLES;
		const storage = getMetadataArgsStorage();
		const tableOf = (entity: unknown) => storage.tables.find((table) => table.target === entity)?.name;

		measured.declared = storage.columns
			.filter(({ target }) => entities.includes(target as EntityClass))
			.filter(({ options }) => options.charset === 'ascii' && options.collation === 'ascii_bin')
			.map(({ target, propertyName }) => `${tableOf(target)}.${propertyName}`);
		measured.migrated = tables.flatMap((table) =>
			table.columns
				.filter(({ type }) => type.mysql.includes('CHARACTER SET ascii COLLATE ascii_bin'))
				.map(({ name }) => `${table.name}.${name}`)
		);
	});
	return measured;
}

async function measure(): Promise<IMeasurement> {
	// The mapping depends on the database as well: the live-unique rules take a key column on MySQL.
	return decoratedFor({ DB_ORM: 'mikro-orm', DB_TYPE: 'better-sqlite3' }, async () => {
		let measurement: IMeasurement | undefined;
		await jest.isolateModulesAsync(async () => {
			const { CORE_STAND_IN } = require('./testing/core-stand-in');
			jest.doMock('@gauzy/core', () => CORE_STAND_IN);
			const { MANUFACTURING_ENTITIES } = require('./manufacturing-entities');
			const { MANUFACTURING_TABLES } = require('./database/manufacturing-migrations');
			const { DataSource } = require('typeorm');
			const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
			const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
			const entities: EntityClass[] = MANUFACTURING_ENTITIES;

			const dataSource = new DataSource({
				type: 'better-sqlite3',
				database: ':memory:',
				entities,
				synchronize: false
			});
			await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
			const orm = await MikroORM.init({
				driver: BetterSqliteDriver,
				dbName: ':memory:',
				entities,
				namingStrategy: EntityCaseNamingStrategy,
				connect: false,
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});
			try {
				measurement = {
					typeOrm: entities.map((entity) => typeOrmMapping(dataSource.getMetadata(entity))),
					mikroOrm: entities.map((entity) => mikroOrmMapping(orm.getMetadata().find(entity.name))),
					tables: MANUFACTURING_TABLES
				};
			} finally {
				await orm.close(true);
			}
		});
		if (!measurement) {
			throw new Error('The entities could not be measured.');
		}
		return measurement;
	});
}

describe('manufacturing entities under both ORMs', () => {
	let measurement: IMeasurement;

	beforeAll(async () => {
		measurement = await measure();
	}, 120_000);

	const mappingOf = (orm: 'typeOrm' | 'mikroOrm', table: IManufacturingTable): IMapping => {
		const mapping = measurement[orm].find((candidate) => candidate.table === table.name);
		if (!mapping) {
			throw new Error(`${orm} maps no entity to ${table.name}.`);
		}
		return mapping;
	};

	it('map one entity to each table, the same ones in both ORMs', () => {
		const tables = measurement.tables.map((table) => table.name).sort();

		expect(measurement.typeOrm.map((mapping) => mapping.table).sort()).toEqual(tables);
		expect(measurement.mikroOrm.map(({ entity, table }) => ({ entity, table }))).toEqual(
			measurement.typeOrm.map(({ entity, table }) => ({ entity, table }))
		);
	});

	it.each(['typeOrm', 'mikroOrm'] as const)(
		'%s maps the base columns and each column of the migrated table, with its nullability and size',
		(orm) => {
			for (const table of measurement.tables) {
				const mapping = mappingOf(orm, table);
				const own = mapping.columns.filter((column) => !BASE_COLUMNS.includes(column.name));

				expect({ table: table.name, columns: own }).toEqual({
					table: table.name,
					columns: migratedColumns(table)
				});
				expect(mapping.columns).toHaveLength(BASE_COLUMNS.length + table.columns.length);
			}
		}
	);

	it('relate a row to the ones it names as its foreign keys do', () => {
		for (const table of measurement.tables) {
			const isNullable = (name: string) =>
				table.columns.find((column) => column.name === name)?.nullable === true;
			const foreignKeys = table.foreignKeys ?? [];
			const references = foreignKeys.map(
				(key) => `${key.column} -> ${key.references} ${isNullable(key.column)} ${key.onDelete}`
			);

			expect({ table: table.name, references: mappingOf('typeOrm', table).references }).toEqual({
				table: table.name,
				references: references.sort()
			});
			expect({ table: table.name, references: mappingOf('mikroOrm', table).references }).toEqual({
				table: table.name,
				references: foreignKeys.map((key) => `${key.column} ${isNullable(key.column)}`).sort()
			});
		}
	});

	it('declare each index and unique rule as the migration creates it', () => {
		for (const table of measurement.tables) {
			expect({ table: table.name, indexes: mappingOf('typeOrm', table).indexes }).toEqual({
				table: table.name,
				indexes: migratedIndexes(table)
			});

			const names = [...(table.indexes ?? []), ...(table.liveUniques ?? [])].map(({ name }) => name);
			expect({ table: table.name, indexes: mappingOf('mikroOrm', table).indexes }).toEqual({
				table: table.name,
				indexes: names.sort()
			});
		}
	});

	it('hold ASCII only where the migration says so on MySQL, so that a long text fits in an index', async () => {
		const environment = { DB_ORM: 'typeorm', DB_TYPE: 'mysql' };
		const { declared, migrated } = await decoratedFor(environment, measureMysqlAsciiColumns);

		expect(migrated).toEqual(['bill_of_materials_explosion.path']);
		expect(declared).toEqual(migrated);
	}, 120_000);
});
