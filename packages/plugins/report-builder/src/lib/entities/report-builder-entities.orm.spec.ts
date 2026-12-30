import type { EntityMetadata as MikroOrmEntityMetadata } from '@mikro-orm/core';
import type { EntityMetadata as TypeOrmEntityMetadata } from 'typeorm';
import type { IReportBuilderTable } from '../database/report-builder-tables';

/**
 * Both ORMs map every report builder entity onto the table its migration creates: the same table name, the same
 * columns, the same required columns and the same text lengths.
 *
 * Gauzy registers plugin entities with both ORMs, and under `DB_ORM=mikro-orm` both run on one database whose tables
 * the migrations created, so a mapping that names another column, or a column whose type the ORM cannot read, stops
 * a statement or the boot. The entities are compiled here with the plugin's own compiler settings, as the plugin is
 * built, and decorated by the platform's own `MultiORMEntity` and `MultiORMColumn` under `DB_ORM=mikro-orm`, which
 * registers both ORMs' metadata. Their base entity is a stand-in with the base entity's twelve columns and no
 * relations: the base entity's own mapping is the core parity check's, and its relations reach the whole platform.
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
	readonly tables: readonly IReportBuilderTable[];
}

type EntityClass = new (...args: never[]) => object;

/** The own columns a migration creates, as both ORMs should map them. */
function migratedColumns(spec: IReportBuilderTable): IMappedColumn[] {
	return spec.columns.map((column) => {
		const sqlite = column.type.sqlite;
		const length = /^varchar\((\d+)\)/.exec(sqlite);
		const required = sqlite.includes('NOT NULL');
		if (length) {
			return { name: column.name, required, length: Number(length[1]) };
		}
		return { name: column.name, required };
	});
}

function byName(left: IMappedColumn, right: IMappedColumn): number {
	return left.name.localeCompare(right.name);
}

function typeOrmMapping(metadata: TypeOrmEntityMetadata): IMapping {
	const columns = metadata.columns.map((column) => {
		const length = Number(column.length);
		const mapped: IMappedColumn = { name: column.databaseName, required: !column.isNullable };
		if (length > 0) {
			return { ...mapped, length };
		}
		return mapped;
	});
	return { entity: metadata.name, table: metadata.tableName, columns: columns.sort(byName) };
}

function mikroOrmMapping(metadata: MikroOrmEntityMetadata): IMapping {
	const columns: IMappedColumn[] = [];
	for (const property of Object.values(metadata.properties)) {
		for (const fieldName of property.fieldNames ?? []) {
			const mapped: IMappedColumn = { name: fieldName, required: property.nullable !== true };
			if (property.length) {
				columns.push({ ...mapped, length: Number(property.length) });
				continue;
			}
			columns.push(mapped);
		}
	}
	return { entity: metadata.className, table: metadata.tableName, columns: columns.sort(byName) };
}

/** The base entity's twelve columns, mapped by the platform's own column decorator and the ORMs' key and dates. */
function standInBaseEntity(): EntityClass {
	const { MultiORMColumn } = jest.requireActual('@gauzy/core/src/lib/core/decorators/entity/column.decorator');
	const { CreateDateColumn, DeleteDateColumn, PrimaryGeneratedColumn, UpdateDateColumn } =
		jest.requireActual('typeorm');
	const { PrimaryKey, Property } = jest.requireActual('@mikro-orm/core');

	abstract class TenantOrganizationBaseEntity {
		@DeleteDateColumn()
		@Property({ nullable: true })
		deletedAt?: Date;

		@CreateDateColumn()
		@Property()
		createdAt?: Date;

		@UpdateDateColumn()
		@Property()
		updatedAt?: Date;

		@MultiORMColumn({ nullable: true })
		createdByUserId?: string;

		@MultiORMColumn({ nullable: true })
		updatedByUserId?: string;

		@MultiORMColumn({ nullable: true })
		deletedByUserId?: string;

		@PrimaryGeneratedColumn('uuid')
		@PrimaryKey({ type: 'uuid' })
		id?: string;

		@MultiORMColumn({ type: 'boolean', nullable: true, default: true })
		isActive?: boolean;

		@MultiORMColumn({ type: 'boolean', nullable: true, default: false })
		isArchived?: boolean;

		@MultiORMColumn({ nullable: true })
		archivedAt?: Date;

		@MultiORMColumn({ nullable: true })
		tenantId?: string;

		@MultiORMColumn({ nullable: true })
		organizationId?: string;
	}
	return TenantOrganizationBaseEntity as unknown as EntityClass;
}

async function measure(): Promise<IMeasurement> {
	const previous = process.env['DB_ORM'];
	process.env['DB_ORM'] = 'mikro-orm';
	try {
		let measurement: IMeasurement = { typeOrm: [], mikroOrm: [], tables: [] };
		await jest.isolateModulesAsync(async () => {
			jest.doMock('@gauzy/core', () => ({
				...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity/column.decorator'),
				...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity/entity.decorator'),
				...jest.requireActual('@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'),
				// The migrations call the shared role grant step from core while they load (roleGrantsOf).
				...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
				TenantOrganizationBaseEntity: standInBaseEntity()
			}));
			const { REPORT_BUILDER_ENTITIES } = require('./index');
			const { REPORT_BUILDER_TABLES } = require('../database/report-builder-migrations');
			const { DataSource } = require('typeorm');
			const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
			const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
			const entities: EntityClass[] = REPORT_BUILDER_ENTITIES;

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
				const typeOrm = entities.map((entity) => typeOrmMapping(dataSource.getMetadata(entity)));
				const mikroOrm = entities.map((entity) => mikroOrmMapping(orm.getMetadata().find(entity.name)));
				measurement = { typeOrm, mikroOrm, tables: REPORT_BUILDER_TABLES };
			} finally {
				await orm.close(true);
			}
		});
		return measurement;
	} finally {
		if (previous === undefined) {
			delete process.env['DB_ORM'];
		} else {
			process.env['DB_ORM'] = previous;
		}
	}
}

describe('report builder entities under both ORMs', () => {
	let measurement: IMeasurement;

	beforeAll(async () => {
		measurement = await measure();
	}, 120_000);

	/** The table spec of the table an ORM names. */
	function specOf(mapping: IMapping): IReportBuilderTable {
		const spec = measurement.tables.find((table) => table.table === mapping.table);
		expect({ entity: mapping.entity, migrated: spec !== undefined }).toEqual({
			entity: mapping.entity,
			migrated: true
		});
		return spec as IReportBuilderTable;
	}

	/** The mapped columns besides the base entity's. */
	function ownColumns(mapping: IMapping): IMappedColumn[] {
		return mapping.columns.filter((column) => !BASE_COLUMNS.includes(column.name));
	}

	it('maps at least one entity, the same ones in both ORMs', () => {
		expect(measurement.typeOrm.length).toBeGreaterThan(0);
		expect(measurement.mikroOrm.map((mapping) => mapping.entity)).toEqual(
			measurement.typeOrm.map((mapping) => mapping.entity)
		);
	});

	it.each(['typeOrm', 'mikroOrm'] as const)(
		'%s maps each entity to its migrated table: the base columns, then its own with their nullability and lengths',
		(orm) => {
			for (const mapping of measurement[orm]) {
				const spec = specOf(mapping);
				expect({ entity: mapping.entity, columns: ownColumns(mapping) }).toEqual({
					entity: mapping.entity,
					columns: migratedColumns(spec).sort(byName)
				});
				expect(mapping.columns.map((column) => column.name)).toEqual(expect.arrayContaining(BASE_COLUMNS));
				expect(mapping.columns).toHaveLength(BASE_COLUMNS.length + spec.columns.length);
			}
		}
	);

	it('maps one entity to each table, on both ORMs', () => {
		const typeOrmTables = measurement.typeOrm.map((mapping) => mapping.table);
		expect(new Set(typeOrmTables).size).toBe(typeOrmTables.length);
		expect(measurement.mikroOrm.map((mapping) => mapping.table)).toEqual(typeOrmTables);
	});
});
