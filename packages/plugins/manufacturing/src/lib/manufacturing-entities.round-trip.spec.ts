import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MikroORM } from '@mikro-orm/core';
import type { DataSource, EntityMetadata } from 'typeorm';
import { BASE_COLUMNS } from './testing/table-columns';

/**
 * A row of every entity, with every column set, written by one ORM into the tables of the migration and read back by the
 * other: a decimal keeps its digits, a date its day, and a list or an object its content. The two run on one database
 * under `DB_ORM=mikro-orm`, so a value one of them stores its own way reaches the other as something else.
 */

type EntityClass = new (...args: never[]) => object;
type Row = Record<string, unknown>;

const COSTED_AT = new Date('2027-03-04T05:06:07.000Z');

/** What an entity stores as JSON, by property. */
const JSON_VALUES: Row = {
	instructionFileIds: [randomUUID(), randomUUID()],
	costBasisFacts: { rateBasis: 'VALUATION', costedAt: COSTED_AT.toISOString() },
	valueMap: { oak: 'pine' }
};

/** A value of the column, other than its default and with as many digits as it holds. */
function valueOf(column: EntityMetadata['columns'][number]): unknown {
	if (column.propertyName in JSON_VALUES) {
		return JSON_VALUES[column.propertyName];
	}
	switch (column.type) {
		case 'boolean':
		case Boolean:
			return column.default !== true;
		case 'integer':
			return 7;
		case 'numeric':
			return `12.${'0'.repeat((column.scale ?? 1) - 1)}5`;
		case 'date':
			return '2027-01-31';
		case 'varchar':
			return 'x'.repeat(Number(column.length));
		case 'text':
			return 'Sand it, then paint it.';
		case 'uuid':
			return randomUUID();
		case Date:
		case 'datetime':
			return COSTED_AT;
		default:
			throw new Error(
				`No value for ${column.entityMetadata.name}.${column.propertyName} (${String(column.type)}).`
			);
	}
}

describe('a row of each manufacturing entity', () => {
	let directory: string;
	let dataSource: DataSource;
	let orm: MikroORM;
	let entities: EntityClass[];
	const { DB_ORM, DB_TYPE } = process.env;

	beforeAll(async () => {
		Object.assign(process.env, { DB_ORM: 'mikro-orm', DB_TYPE: 'better-sqlite3' });
		directory = mkdtempSync(join(tmpdir(), 'gauzy-manufacturing-entities-'));
		const database = join(directory, 'test.sqlite3');

		await jest.isolateModulesAsync(async () => {
			const { CORE_STAND_IN } = require('./testing/core-stand-in');
			jest.doMock('@gauzy/core', () => CORE_STAND_IN);
			entities = require('./manufacturing-entities').MANUFACTURING_ENTITIES;
			const { CreateManufacturingStructureTables1791000089100: Migration } = require('./database/migrations');
			const typeorm = require('typeorm');
			const { MikroORM: Orm, EntityCaseNamingStrategy } = require('@mikro-orm/core');
			const { TypeOrmCompatibleBetterSqliteDriver } = require('@gauzy/config');

			const source: DataSource = new typeorm.DataSource({
				type: 'better-sqlite3',
				database,
				entities,
				synchronize: false
			});
			dataSource = source;
			await source.initialize();
			for (const table of ['organization', 'tenant']) {
				await source.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
			}
			const queryRunner = source.createQueryRunner();
			await new Migration().up(queryRunner);
			await queryRunner.release();

			orm = await Orm.init({
				driver: TypeOrmCompatibleBetterSqliteDriver,
				forceUtcTimezone: true,
				dbName: database,
				entities,
				namingStrategy: EntityCaseNamingStrategy,
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});
		});
	}, 120_000);

	afterAll(async () => {
		await orm?.close(true);
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		rmSync(directory, { recursive: true, force: true });
		for (const [name, value] of Object.entries({ DB_ORM, DB_TYPE })) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
	});

	/** One row of every entity; a reference names the row of the entity before it. */
	const rowsOfEveryEntity = (): Map<EntityClass, Row> => {
		const rows = new Map<EntityClass, Row>();
		const idOf = new Map(entities.map((entity) => [dataSource.getMetadata(entity).tableName, randomUUID()]));
		for (const entity of entities) {
			const metadata = dataSource.getMetadata(entity);
			const row: Row = { id: idOf.get(metadata.tableName) };
			for (const column of metadata.columns.filter(({ databaseName }) => !BASE_COLUMNS.includes(databaseName))) {
				const target = column.referencedColumn?.entityMetadata.tableName;
				row[column.databaseName] = target ? idOf.get(target) : valueOf(column);
			}
			rows.set(entity, row);
		}
		return rows;
	};

	/** The row as MikroORM takes it: a reference is stated by its relation, as the platform's insert states it. */
	const statedByRelations = (entity: EntityClass, row: Row): Row => {
		const stated: Row = { ...row, createdAt: COSTED_AT, updatedAt: COSTED_AT };
		for (const relation of dataSource.getMetadata(entity).manyToOneRelations) {
			const column = relation.joinColumns[0].databaseName;
			if (column in stated) {
				stated[relation.propertyName] = stated[column];
				delete stated[column];
			}
		}
		return stated;
	};

	/** The row in both ORMs' reading, with the columns of `row` only. */
	const readings = async (entity: EntityClass, row: Row): Promise<Record<'typeOrm' | 'mikroOrm', Row>> => {
		const where = { id: row['id'] } as object;
		const written = (found: object): Row =>
			Object.fromEntries(Object.keys(row).map((name) => [name, (found as Row)[name]]));
		return {
			typeOrm: written(await dataSource.getRepository(entity).findOneByOrFail(where)),
			mikroOrm: written(await orm.em.fork().findOneOrFail(entity, where))
		};
	};

	it('written by TypeORM reads the same in both ORMs', async () => {
		for (const [entity, row] of rowsOfEveryEntity()) {
			await dataSource.getRepository(entity).insert({ ...row });

			expect({ entity: entity.name, ...(await readings(entity, row)) }).toEqual({
				entity: entity.name,
				typeOrm: row,
				mikroOrm: row
			});
		}
	});

	it('written by MikroORM reads the same in both ORMs', async () => {
		for (const [entity, row] of rowsOfEveryEntity()) {
			const manager = orm.em.fork();
			manager.persist(manager.create(entity, statedByRelations(entity, row) as never));
			await manager.flush();

			expect({ entity: entity.name, ...(await readings(entity, row)) }).toEqual({
				entity: entity.name,
				typeOrm: row,
				mikroOrm: row
			});
		}
	});
});
