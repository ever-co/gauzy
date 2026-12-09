// Must stay first: loads the entity graph before anything else pulls an entity.
import 'reflect-metadata';
import '../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { Entity as MikroOrmEntity, MikroORM, PrimaryKey, Property, Type } from '@mikro-orm/core';
import {
	Column,
	ColumnOptions,
	DataSource,
	Entity,
	getMetadataArgsStorage,
	PrimaryColumn,
	QueryRunner,
	ValueTransformer
} from 'typeorm';
import { parseMikroOrmColumnOptions } from '../core/decorators/entity/column.helper';
import { coreEntities } from '../core/entities';
import { ExtendItemMasterColumns1791000022900 } from '../database/migrations/1791000022900-ExtendItemMasterColumns';
import { UnitConversion } from './unit-conversion.entity';

const SCOPE_INDEX = 'UQ_unit_conversion_scope_unit';

/** The statements the migration runs on a database, recorded without a server; every table probe answers `hasTable`. */
async function migrationStatements(type: string, hasTable: boolean): Promise<string[]> {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: false,
		hasTable: async () => hasTable,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
	await new ExtendItemMasterColumns1791000022900().up(queryRunner);
	return statements;
}

/** The columns `unit_conversion` gets from the migration's `CREATE TABLE` on a database. */
async function migrationTableColumns(type: string): Promise<string[]> {
	const statements = await migrationStatements(type, false);
	const createTable = statements.find((sql) => sql.startsWith('CREATE TABLE')) ?? '';
	const definitions = createTable.matchAll(/(?:\(|, )[`"](\w+)[`"] (?=[a-z]|TIMESTAMP)/g);
	return [...definitions].map((definition) => definition[1]);
}

/** The columns TypeORM maps for the entity, the ones of its base classes included. */
function mappedColumns(entity: typeof UnitConversion): string[] {
	const targets: unknown[] = [];
	let target: unknown = entity;
	while (target !== Function.prototype) {
		targets.push(target);
		target = Object.getPrototypeOf(target);
	}
	const columns = getMetadataArgsStorage().columns.filter((column) => targets.includes(column.target));
	return columns.map((column) => column.options.name ?? column.propertyName);
}

/** The columns of the unique indexes the migration creates on a database, by name, recorded without a server. */
async function migrationUniqueIndexes(type: string): Promise<Map<string, string[]>> {
	const statements = await migrationStatements(type, true);
	const indexes = new Map<string, string[]>();
	for (const sql of statements) {
		const [, name, tuple] = /^CREATE UNIQUE INDEX [`"](\w+)[`"] ON [`"]\w+[`"] \(([^)]*)\)/.exec(sql) ?? [];
		if (name) {
			indexes.set(name, tuple.replace(/[`"]/g, '').split(', '));
		}
	}
	return indexes;
}

const unitConversionByType = new Map<string, Promise<typeof UnitConversion>>();

/** The entity as an installation on `type` decorates it, loaded once per type. */
function unitConversionOn(type: string): Promise<typeof UnitConversion> {
	if (!unitConversionByType.has(type)) {
		unitConversionByType.set(type, loadUnitConversionOn(type));
	}
	return unitConversionByType.get(type) as Promise<typeof UnitConversion>;
}

/** The entity loaded again with `type` as the database type, which a class reads when it is defined. */
async function loadUnitConversionOn(type: string): Promise<typeof UnitConversion> {
	const previousType = process.env.DB_TYPE;
	process.env.DB_TYPE = type;
	let entity: typeof UnitConversion | undefined;
	try {
		await jest.isolateModulesAsync(async () => {
			require('../core/entities/internal');
			entity = require('./unit-conversion.entity').UnitConversion;
		});
	} finally {
		restoreDatabaseType(previousType);
	}
	return entity as typeof UnitConversion;
}

function restoreDatabaseType(previousType: string | undefined): void {
	if (previousType === undefined) {
		delete process.env.DB_TYPE;
		return;
	}
	process.env.DB_TYPE = previousType;
}

/**
 * The item and organization unit conversions: the table `ExtendItemMasterColumns1791000022900` creates, mapped for
 * both ORMs with one live conversion per organization, scope and unit.
 */
describe('UnitConversion', () => {
	const columnOf = (propertyName: string) =>
		getMetadataArgsStorage().columns.find(
			(column) => column.target === UnitConversion && column.propertyName === propertyName
		);

	/** The options of a mapped column; a column the entity no longer maps fails here by name, not with a TypeError. */
	const optionsOf = (propertyName: string): ColumnOptions => {
		const column = columnOf(propertyName);
		if (!column) {
			throw new Error(`UnitConversion maps no "${propertyName}" column.`);
		}
		return column.options;
	};

	it('is registered with the ORMs on the unit_conversion table', () => {
		const table = getMetadataArgsStorage().tables.find((entry) => entry.target === UnitConversion);

		expect(coreEntities).toContain(UnitConversion);
		expect(table?.name).toBe('unit_conversion');
	});

	it('requires the unit, the factor and the scope, and leaves the item and the variant optional', () => {
		expect(columnOf('unitId')?.options.nullable).toBeFalsy();
		expect(columnOf('factor')?.options).toMatchObject({ type: 'numeric', precision: 24, scale: 12 });
		expect(columnOf('factor')?.options.nullable).toBeFalsy();
		expect(columnOf('scopeKey')?.options).toMatchObject({ type: 'varchar', length: 48 });
		expect(columnOf('productId')?.options.nullable).toBe(true);
		expect(columnOf('variantId')?.options.nullable).toBe(true);
		expect(columnOf('isWholeNumber')?.options.nullable).toBe(true);
	});

	it('stores and reads a factor beyond the precision of a number digit for digit, on both ORMs', () => {
		const factor = '123456789012.123456789012';
		expect(columnOf('factor')).toBeDefined();
		const options = optionsOf('factor');
		const typeOrm = options.transformer as ValueTransformer;
		const mikroOrm = parseMikroOrmColumnOptions({ type: options.type, options: { ...options } }).type as Type;

		expect(typeOrm.to(factor)).toBe(factor);
		expect(typeOrm.from(factor)).toBe(factor);
		expect(mikroOrm.convertToDatabaseValue(factor, undefined as never)).toBe(factor);
		expect(mikroOrm.convertToJSValue(factor, undefined as never)).toBe(factor);
		expect(mikroOrm.getColumnType(undefined as never, undefined as never)).toBe('numeric(24,12)');
	});

	it('keeps one live conversion per organization, scope and unit', () => {
		const index = getMetadataArgsStorage().indices.find(
			(entry) => entry.target === UnitConversion && entry.name === 'UQ_unit_conversion_scope_unit'
		);

		expect(index?.columns).toEqual(['organizationId', 'scopeKey', 'unitId']);
		expect(index?.unique).toBe(true);
		expect(index?.where).toBe('"deletedAt" IS NULL');
	});

	describe('the unique rule under schema synchronization', () => {
		const scopeIndexOf = (entity: typeof UnitConversion) =>
			getMetadataArgsStorage().indices.find((entry) => entry.target === entity && entry.name === SCOPE_INDEX);

		it('is kept and created off MySQL, where the migration indexes the declared columns', async () => {
			for (const type of ['postgres', 'better-sqlite3']) {
				const index = scopeIndexOf(await unitConversionOn(type));
				const columns = (await migrationUniqueIndexes(type)).get(SCOPE_INDEX);
				expect({ type, columns, synchronize: index?.synchronize }).toEqual({
					type,
					columns: index?.columns,
					synchronize: true
				});
			}
		});

		it('is left to the migration on MySQL, which holds it through a key column the entity does not map', async () => {
			const index = scopeIndexOf(await unitConversionOn('mysql'));
			const columns = (await migrationUniqueIndexes('mysql')).get(SCOPE_INDEX);
			const sameColumns = JSON.stringify(columns) === JSON.stringify(index?.columns);

			expect(columns).toEqual(['organizationId', 'scopeKey', 'unitId', 'deletedKey']);
			expect({ sameColumns, synchronize: index?.synchronize }).toEqual({
				sameColumns: false,
				synchronize: false
			});
		});
	});

	describe('the table under schema synchronization', () => {
		const unmappedColumns = async (type: string, entity: typeof UnitConversion) => {
			const mapped = mappedColumns(entity);
			const created = await migrationTableColumns(type);
			return created.filter((column) => !mapped.includes(column));
		};
		const isSynchronized = (entity: typeof UnitConversion) => {
			const table = getMetadataArgsStorage().tables.find((entry) => entry.target === entity);
			return table?.synchronize !== false;
		};

		it('is synchronized off MySQL, where the migration creates only columns the entity maps', async () => {
			for (const type of ['postgres', 'better-sqlite3']) {
				const entity = await unitConversionOn(type);
				const unmapped = await unmappedColumns(type, entity);
				expect({ type, unmapped, synchronized: isSynchronized(entity) }).toEqual({
					type,
					unmapped: [],
					synchronized: true
				});
			}
		});

		it('is left to the migration on MySQL, which adds a key column the entity does not map', async () => {
			const entity = await unitConversionOn('mysql');
			const unmapped = await unmappedColumns('mysql', entity);
			const leftToMigration = unmapped.length === 0 || !isSynchronized(entity);

			expect(unmapped).toEqual(['deletedKey']);
			expect(leftToMigration).toBe(true);
		});
	});

	/**
	 * A table holding only the factor, mapped with the options of the entity's own column: the whole entity would
	 * pull the tenant and organization graph in. SQLite's numeric columns keep about fifteen significant digits, so the
	 * largest factor the column accepts is stored as `1000000000000`, one integer digit beyond the column. MikroORM
	 * passes every value it reads back through `to()` to compare it later, so a read `to()` refuses fails the query.
	 */
	describe('saved and read on SQLite', () => {
		const BOUNDARY_FACTOR = '999999999999.999999999999';
		const BEYOND_COLUMN_FACTOR = '1000000000000';
		const factorOptions = optionsOf('factor');

		@Entity('unit_conversion_factor_fixture')
		class TypeOrmFactorFixture {
			@PrimaryColumn({ type: 'varchar' })
			id!: string;

			@Column(factorOptions)
			factor!: string;
		}

		@MikroOrmEntity({ tableName: 'unit_conversion_factor_fixture' })
		class MikroOrmFactorFixture {
			@PrimaryKey({ type: 'string' })
			id!: string;

			@Property(parseMikroOrmColumnOptions({ type: factorOptions.type, options: { ...factorOptions } }) as object)
			factor!: string;
		}

		describe('through TypeORM', () => {
			let dataSource: DataSource;

			beforeAll(async () => {
				dataSource = new DataSource({
					type: 'better-sqlite3',
					database: ':memory:',
					entities: [TypeOrmFactorFixture],
					synchronize: true,
					logging: false
				});
				await dataSource.initialize();
			});

			afterAll(async () => {
				await dataSource?.destroy();
			});

			it('reads the largest factor back as it was saved, though SQLite stored it rounded', async () => {
				const repository = dataSource.getRepository(TypeOrmFactorFixture);
				await repository.save({ id: 'boundary', factor: BOUNDARY_FACTOR });

				const [stored] = await dataSource.query(
					'SELECT "factor" FROM "unit_conversion_factor_fixture" WHERE "id" = ?',
					['boundary']
				);
				const loaded = await repository.findOneByOrFail({ id: 'boundary' });

				expect(stored.factor).toBe(1000000000000);
				expect(loaded.factor).toBe(BOUNDARY_FACTOR);
			});

			it('still refuses to store a factor beyond the column', async () => {
				const repository = dataSource.getRepository(TypeOrmFactorFixture);

				await expect(repository.save({ id: 'beyond', factor: BEYOND_COLUMN_FACTOR })).rejects.toThrow(
					BadRequestException
				);
			});
		});

		describe('through MikroORM', () => {
			let orm: MikroORM;

			beforeAll(async () => {
				orm = await MikroORM.init({
					driver: BetterSqliteDriver,
					dbName: ':memory:',
					entities: [MikroOrmFactorFixture],
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false }
				});
				await orm.schema.createSchema();
			});

			afterAll(async () => {
				await orm?.close(true);
			});

			it('reads the largest factor back as it was saved, though SQLite stored it rounded', async () => {
				const em = orm.em.fork();
				em.persist(em.create(MikroOrmFactorFixture, { id: 'boundary', factor: BOUNDARY_FACTOR }));
				await em.flush();
				em.clear();

				const loaded = await em.findOneOrFail(MikroOrmFactorFixture, { id: 'boundary' });

				expect(loaded.factor).toBe(BOUNDARY_FACTOR);
			});

			it('still refuses to store a factor beyond the column', async () => {
				const storeBeyondColumn = async () => {
					const em = orm.em.fork();
					em.persist(em.create(MikroOrmFactorFixture, { id: 'beyond', factor: BEYOND_COLUMN_FACTOR }));
					await em.flush();
				};

				await expect(storeBeyondColumn()).rejects.toThrow(BadRequestException);
			});
		});
	});
});
