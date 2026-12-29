import type { EntityMetadata as MikroOrmEntityMetadata } from '@mikro-orm/core';
import type { EntityMetadata as TypeOrmEntityMetadata } from 'typeorm';
import type { ITimeOffTable } from './database/time-off-policies-tables';

/**
 * Both ORMs map every entity of the plugin onto the table its migration creates: the same table name, the same
 * columns, the same required columns and the same text lengths, and the same unique rules.
 *
 * Under `DB_ORM=mikro-orm` both ORMs run on one database whose tables the migrations created, so a mapping that names
 * another column stops a statement or the boot. The entities are decorated here by the platform's own decorators,
 * which register both ORMs' metadata; the core entities they name are stand-ins with the base entity's columns.
 */

/** The columns of `TenantOrganizationBaseEntity`, which every table carries. */
const BASE_COLUMNS = [
	'deletedAt',
	'createdAt',
	'updatedAt',
	'createdByUserId',
	'updatedByUserId',
	'deletedByUserId',
	'id',
	'isActive',
	'isArchived',
	'archivedAt',
	'tenantId',
	'organizationId'
];

interface IMappedColumn {
	readonly name: string;
	readonly required: boolean;
	readonly length?: number;
}

interface IMapping {
	readonly entity: string;
	readonly table: string;
	readonly columns: IMappedColumn[];
}

interface IMeasurement {
	readonly typeOrm: IMapping[];
	readonly mikroOrm: IMapping[];
	readonly tables: readonly ITimeOffTable[];
	/** Per table, the indexes TypeORM knows, each as its name and columns, a unique one marked. */
	readonly indexes: Record<string, string[]>;
}

function indexLabel(name: string, columns: readonly string[], unique: boolean): string {
	return `${name} (${columns.join(', ')})${unique ? ' unique' : ''}`;
}

type EntityClass = new (...args: never[]) => object;

function byName(left: { name: string }, right: { name: string }): number {
	return left.name.localeCompare(right.name);
}

function mapped(name: string, required: boolean, length: number): IMappedColumn {
	if (length > 0) {
		return { name, required, length };
	}
	return { name, required };
}

/** The own columns a migration creates, as both ORMs should map them. */
function migratedColumns(table: ITimeOffTable): IMappedColumn[] {
	const columns = table.columns.map((column) => {
		const length = Number(/^varchar\((\d+)\)$/.exec(column.type.sqlite)?.[1] ?? 0);
		return mapped(column.name, column.nullable !== true, length);
	});
	return columns.sort(byName);
}

function typeOrmMapping(metadata: TypeOrmEntityMetadata): IMapping {
	const columns = metadata.columns.map((column) =>
		mapped(column.databaseName, !column.isNullable, Number(column.length))
	);
	return { entity: metadata.name, table: metadata.tableName, columns: columns.sort(byName) };
}

/** MikroORM keeps a reference and its id as two properties of one column; the id says how the column is declared. */
function mikroOrmMapping(metadata: MikroOrmEntityMetadata): IMapping {
	const columns = new Map<string, IMappedColumn>();
	const properties = Object.values(metadata.properties);
	const references = properties.filter((property) => property.kind !== 'scalar');
	const scalars = properties.filter((property) => property.kind === 'scalar');
	for (const property of [...references, ...scalars]) {
		// An id has the length of its type, not one the entity declares.
		const length = property.type === 'uuid' ? 0 : Number(property.length ?? 0);
		for (const name of property.fieldNames ?? []) {
			columns.set(name, mapped(name, property.nullable !== true, length));
		}
	}
	return { entity: metadata.className, table: metadata.tableName, columns: [...columns.values()].sort(byName) };
}

/** The columns MikroORM writes for a reference, with whether the reference may be empty. */
function referencesOf(metadata: MikroOrmEntityMetadata): string[] {
	return Object.values(metadata.properties)
		.filter((property) => property.kind !== 'scalar')
		.flatMap((property) => (property.fieldNames ?? []).map((name) => `${name} ${property.nullable === true}`));
}

async function measure(): Promise<IMeasurement & { references: Record<string, string[]> }> {
	const previous = process.env['DB_ORM'];
	process.env['DB_ORM'] = 'mikro-orm';
	try {
		let measurement: Awaited<ReturnType<typeof measure>> | undefined;
		await jest.isolateModulesAsync(async () => {
			const { CORE_ENTITIES, CORE_STAND_IN } = require('./testing/core-stand-in');
			jest.doMock('@gauzy/core', () => CORE_STAND_IN);
			const { TIME_OFF_POLICIES_ENTITIES } = require('./time-off-policies-entities');
			const { TIME_OFF_LEDGER_AND_ACCRUAL_TABLES } = require('./database/migrations');
			const { DataSource } = require('typeorm');
			const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
			const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
			const own: EntityClass[] = TIME_OFF_POLICIES_ENTITIES;
			const entities: EntityClass[] = [...CORE_ENTITIES, ...own];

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
				const typeOrmMetadata: TypeOrmEntityMetadata[] = own.map((entity) => dataSource.getMetadata(entity));
				const mikroOrmMetadata: MikroOrmEntityMetadata[] = own.map((entity) =>
					orm.getMetadata().find(entity.name)
				);
				measurement = {
					typeOrm: typeOrmMetadata.map(typeOrmMapping),
					mikroOrm: mikroOrmMetadata.map(mikroOrmMapping),
					tables: TIME_OFF_LEDGER_AND_ACCRUAL_TABLES,
					indexes: Object.fromEntries(
						typeOrmMetadata.map((metadata) => [
							metadata.tableName,
							metadata.indices.map((index) =>
								indexLabel(
									index.name,
									index.columns.map((column) => column.databaseName),
									index.isUnique
								)
							)
						])
					),
					references: Object.fromEntries(
						mikroOrmMetadata.map((metadata) => [metadata.tableName, referencesOf(metadata)])
					)
				};
			} finally {
				await orm.close(true);
			}
		});
		if (!measurement) {
			throw new Error('The entities could not be measured.');
		}
		return measurement;
	} finally {
		if (previous === undefined) {
			delete process.env['DB_ORM'];
		} else {
			process.env['DB_ORM'] = previous;
		}
	}
}

describe('time-off policies entities under both ORMs', () => {
	let measurement: Awaited<ReturnType<typeof measure>>;

	beforeAll(async () => {
		measurement = await measure();
	}, 120_000);

	it('map one entity to each table, the same ones in both ORMs', () => {
		const tables = measurement.tables.map((table) => table.name).sort();

		expect(measurement.typeOrm.map((mapping) => mapping.table).sort()).toEqual(tables);
		expect(measurement.mikroOrm.map(({ entity, table }) => ({ entity, table }))).toEqual(
			measurement.typeOrm.map(({ entity, table }) => ({ entity, table }))
		);
	});

	it.each(['typeOrm', 'mikroOrm'] as const)(
		'%s maps the base columns and each column of the migrated table, with its nullability and length',
		(orm) => {
			for (const table of measurement.tables) {
				const mapping = measurement[orm].find((candidate) => candidate.table === table.name);
				const own = mapping?.columns.filter((column) => !BASE_COLUMNS.includes(column.name));

				expect({ table: table.name, columns: own }).toEqual({
					table: table.name,
					columns: migratedColumns(table)
				});
				expect(mapping?.columns).toHaveLength(BASE_COLUMNS.length + table.columns.length);
			}
		}
	);

	it('let a reference be empty in MikroORM exactly where its column may be', () => {
		for (const table of measurement.tables) {
			for (const reference of measurement.references[table.name]) {
				const [name, nullable] = reference.split(' ');
				const column = table.columns.find((candidate) => candidate.name === name);
				expect(`${table.name}.${name} ${column?.nullable === true}`).toBe(`${table.name}.${name} ${nullable}`);
			}
		}
	});

	it('declare each index and unique rule the migration creates', () => {
		for (const table of measurement.tables) {
			const created = table.indexes.map((index) => indexLabel(index.name, index.columns, index.unique === true));
			const declared = measurement.indexes[table.name].filter((label) => label.includes(table.name));
			expect({ table: table.name, indexes: declared.sort() }).toEqual({
				table: table.name,
				indexes: created.sort()
			});
		}
	});
});
