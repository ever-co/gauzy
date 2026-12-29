/**
 * The entities of the plugin under both ORMs, on the SQLite database their migrations create: each maps its table
 * with the same columns, nullability, delete rules and indexes, and the repositories of one ORM read back what the
 * repositories of the other wrote.
 *
 * Under `DB_ORM=mikro-orm` the platform runs both ORMs on one database, so the entities are loaded that way, which
 * registers the metadata of both. The entities map their columns and unique rules for the database `DB_TYPE` names, so
 * it names SQLite here, whatever the shell has set.
 */
import './testing/both-orms';

jest.mock('@gauzy/core', () => jest.requireActual('./testing/performance-core-stand-in').entityCore());

import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	EntityCaseNamingStrategy,
	EntityMetadata as MikroOrmEntityMetadata,
	MikroORM,
	ReferenceKind
} from '@mikro-orm/core';
import { DataSource, EntityMetadata as TypeOrmEntityMetadata, Repository } from 'typeorm';
import { TypeOrmCompatibleBetterSqliteDriver } from '@gauzy/config';
import {
	GoalStateEnum,
	KeyResultMetricEnum,
	KeyResultMetricStatusEnum,
	KeyResultRollupModeEnum,
	QuestionType,
	RatingCriterionKindEnum,
	ResponseKindEnum
} from '@gauzy/contracts';
import {
	EmployeeLevel,
	Goal,
	GoalKPI,
	KeyResult,
	Organization,
	OrganizationPosition,
	Skill,
	Tenant
} from '@gauzy/core';
import { createNewMikroOrmEntity } from '@gauzy/core/src/lib/core/crud/mikro-orm-insert.helper';
import { GOAL_PERFORMANCE_TABLES } from './database/migrations/1791000027110-CreateGoalPerformanceTables';
import { PERFORMANCE_SETUP_TABLES } from './database/migrations/1791000027100-CreatePerformanceSetupTables';
import { IPerformanceTableSpec, tableIndexes } from './database/performance-reviews-tables';
import { PERFORMANCE_REVIEWS_ENTITIES } from './performance-reviews.entities';
import { PERFORMANCE_REVIEWS_REPOSITORIES } from './performance-reviews.repositories';
import { ACME, createPlatformTables, runTableMigrations } from './testing/performance-database';

type EntityClass = new () => object;
type Row = Record<string, unknown>;

const CORE_ENTITIES = [
	Tenant,
	Organization,
	Skill,
	OrganizationPosition,
	EmployeeLevel,
	Goal,
	KeyResult,
	GoalKPI
] as unknown as EntityClass[];
const PERFORMANCE_ENTITIES = [...PERFORMANCE_REVIEWS_ENTITIES] as unknown as EntityClass[];
const TABLES: readonly IPerformanceTableSpec[] = [...PERFORMANCE_SETUP_TABLES, ...GOAL_PERFORMANCE_TABLES];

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

/** What one ORM maps for an entity, in the terms of the migration's table. */
interface IMapping {
	/** Each own column, with whether it takes a null and, for a text column, its length. */
	columns: Record<string, { nullable: boolean; length?: number }>;
	/** Each reference, with its table and delete rule. */
	references: Record<string, string>;
	/** Each named index with its columns. */
	indexes: Record<string, string[]>;
}

const SCOPE = { tenantId: ACME.tenantId, organizationId: ACME.organizationId };

/** One row of every entity, in the order of `PERFORMANCE_REVIEWS_ENTITIES`; `ids` holds the rows written before. */
function sampleRow(entity: string, ids: Record<string, string>): Row {
	const samples: Record<string, Row> = {
		FocusArea: { name: 'Delivery', description: 'Getting the agreed results done on time.' },
		RatingCriterion: {
			name: 'SQL',
			description: null,
			kind: RatingCriterionKindEnum.COMPETENCY,
			skillId: ACME.skillId,
			examples: [{ point: 5, text: 'Tunes the queries of others.' }]
		},
		RatingScale: {
			name: 'Three points',
			points: [
				{ value: 1, label: 'Low', description: null },
				{ value: 2, label: 'Mid', description: 'As agreed.' },
				{ value: 3, label: 'High', description: null }
			],
			bands: [
				{ min: 1, max: 1.5, point: 1 },
				{ min: 1.5, max: 2.5, point: 2 },
				{ min: 2.5, max: 3, point: 3 }
			],
			isDefault: true
		},
		ReviewTemplate: {
			name: 'Standard review',
			description: 'A self review and a manager review.',
			scaleId: ids['RatingScale'],
			focusAreas: [{ focusAreaId: ids['FocusArea'], weight: 100 }],
			selfCriteria: [],
			reviewerCriteria: [{ criterionId: ids['RatingCriterion'], weight: 100 }],
			questions: {
				[ResponseKindEnum.SELF]: {
					version: 1,
					sections: [
						{
							key: 'open',
							questions: [
								{ key: 'pride', type: QuestionType.LONG_TEXT, labels: { en: 'What went well?' } }
							]
						}
					]
				}
			},
			responseKinds: [ResponseKindEnum.SELF, ResponseKindEnum.MANAGER],
			includeCompetencies: true
		},
		ReviewTemplatePosition: {
			templateId: ids['ReviewTemplate'],
			organizationPositionId: ACME.positionId,
			employeeLevelId: ACME.levelId,
			matchKey: `${ACME.positionId}:${ACME.levelId}`
		},
		GoalPerformance: {
			goalId: ACME.goalId,
			focusAreaId: ids['FocusArea'],
			reviewCycleId: '7b000000-0000-4000-8000-000000000001',
			state: GoalStateEnum.IN_PROGRESS,
			startDate: '2027-01-01',
			inAlignmentCycle: true
		},
		KeyResultRollup: {
			keyResultId: ACME.keyResultId,
			mode: KeyResultRollupModeEnum.WEIGHTED,
			lastComputedAt: new Date('2026-12-01T08:30:00.000Z')
		},
		KeyResultMetric: {
			keyResultId: null,
			kpiId: ACME.kpiId,
			metric: KeyResultMetricEnum.DEALS_WON_AMOUNT,
			filter: { employeeIds: ['7b000000-0000-4000-8000-000000000002'] },
			reportDefinitionKey: null,
			measureKey: null,
			fromDate: '2027-01-01',
			toDate: null,
			lastValue: '1250.5',
			lastRefreshedAt: new Date('2026-12-01T09:00:00.000Z'),
			status: KeyResultMetricStatusEnum.SOURCE_UNAVAILABLE,
			error: 'The deals are switched off.'
		}
	};
	return { ...SCOPE, ...samples[entity] };
}

/** The mapping the migration's table asks for. */
function migratedMapping(table: IPerformanceTableSpec): IMapping {
	const columns: IMapping['columns'] = {};
	for (const column of table.columns) {
		const length = /^varchar\((\d+)\)$/.exec(column.type.sqlite);
		const nullable = column.nullable === true;
		columns[column.name] = length ? { nullable, length: Number(length[1]) } : { nullable };
	}
	const references = (table.foreignKeys ?? []).map((key) => [key.column, `${key.references} ${key.onDelete}`]);
	const baseIndexes = [`IDX_${table.name}_tenant`, `IDX_${table.name}_organization`];
	const statusIndexes = [`IDX_${table.name}_is_active`, `IDX_${table.name}_is_archived`];
	const own = tableIndexes('postgres', table).filter(
		(index) => ![...baseIndexes, ...statusIndexes].includes(index.name)
	);
	return {
		columns,
		references: Object.fromEntries(references),
		indexes: Object.fromEntries(own.map((index) => [index.name, [...index.columns]]))
	};
}

function typeOrmMapping(metadata: TypeOrmEntityMetadata): IMapping {
	const columns: IMapping['columns'] = {};
	for (const column of metadata.columns) {
		if (BASE_COLUMNS.includes(column.databaseName)) {
			continue;
		}
		const length = Number(column.length);
		const nullable = column.isNullable;
		columns[column.databaseName] = length > 0 ? { nullable, length } : { nullable };
	}
	const own = metadata.foreignKeys.filter((key) => !BASE_COLUMNS.includes(key.columns[0].databaseName));
	const references = own.map((key) => [
		key.columns[0].databaseName,
		`${key.referencedEntityMetadata.tableName} ${key.onDelete}`
	]);
	const indexes = metadata.indices.map((index) => [index.name, index.columns.map((column) => column.databaseName)]);
	return { columns, references: Object.fromEntries(references), indexes: Object.fromEntries(indexes) };
}

function mikroOrmMapping(metadata: MikroOrmEntityMetadata): IMapping {
	const columns: IMapping['columns'] = {};
	const references: IMapping['references'] = {};
	for (const property of Object.values(metadata.properties)) {
		const [column] = property.fieldNames ?? [];
		if (!column || BASE_COLUMNS.includes(column)) {
			continue;
		}
		if (property.kind === ReferenceKind.MANY_TO_ONE) {
			references[column] = `${property.targetMeta?.tableName} ${String(property.deleteRule).toUpperCase()}`;
		}
		// An id is text of 36 characters on SQLite, where neither the migration nor TypeORM states the length.
		const isId = property.kind === ReferenceKind.MANY_TO_ONE || property.type === 'uuid';
		const length = isId ? 0 : Number(property.length ?? 0);
		const nullable = property.nullable === true;
		// The id column beside a relation is the relation's own, mapped once more for reading: it adds no fact.
		columns[column] ??= length > 0 ? { nullable, length } : { nullable };
	}
	const indexes = metadata.indexes.map((index) => [String(index.name), [index.properties].flat().map(String)]);
	return { columns, references, indexes: Object.fromEntries(indexes) };
}

/** What a saved row reads back as, in the columns of the sample. */
function pick(row: object, sample: Row): Row {
	return Object.fromEntries(Object.keys(sample).map((column) => [column, (row as Row)[column]]));
}

describe('the entities of performance reviews under both ORMs', () => {
	let directory: string;
	let dataSource: DataSource;
	let orm: MikroORM;

	beforeAll(async () => {
		directory = mkdtempSync(join(tmpdir(), 'performance-entities-'));
		const database = join(directory, 'performance.sqlite3');
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database,
			entities: [...CORE_ENTITIES, ...PERFORMANCE_ENTITIES],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		await createPlatformTables(dataSource);
		await runTableMigrations(dataSource);
		orm = await MikroORM.init({
			driver: TypeOrmCompatibleBetterSqliteDriver,
			forceUtcTimezone: true,
			dbName: database,
			entities: [...CORE_ENTITIES, ...PERFORMANCE_ENTITIES],
			namingStrategy: EntityCaseNamingStrategy,
			allowGlobalContext: true
		});
	}, 120_000);

	afterAll(async () => {
		await orm?.close(true);
		await dataSource?.destroy();
		rmSync(directory, { recursive: true, force: true });
	});

	afterEach(async () => {
		for (const table of [...TABLES].reverse()) {
			await dataSource.query(`DELETE FROM "${table.name}"`);
		}
	});

	/** The TypeORM repository class of the entity, over its repository of the data source, as Nest builds it. */
	function typeOrmRepository(entity: EntityClass): Repository<object> {
		const name = `TypeOrm${entity.name}Repository`;
		const RepositoryClass = PERFORMANCE_REVIEWS_REPOSITORIES.find(
			(candidate) => candidate.name === name
		) as unknown as new (inner: Repository<object>) => Repository<object>;
		return new RepositoryClass(dataSource.getRepository(entity));
	}

	function mikroOrmRepository(entity: EntityClass) {
		return orm.em.fork().getRepository(entity);
	}

	/** Inserts a row through the MikroORM repository the way the platform's services build a new one. */
	async function insertWithMikroOrm(entity: EntityClass, row: Row): Promise<string> {
		const repository = mikroOrmRepository(entity);
		const created = createNewMikroOrmEntity(repository, row, { partial: true, managed: true });
		await repository.getEntityManager().persistAndFlush(created);
		return String((created as Row)['id']);
	}

	it('covers every table of the migrations with one entity, in the order of its references', () => {
		const tables = PERFORMANCE_ENTITIES.map((entity) => dataSource.getMetadata(entity).tableName);
		expect(tables).toEqual(TABLES.map((table) => table.name));
	});

	it.each(
		TABLES.map((table, index) => [PERFORMANCE_ENTITIES[index].name, PERFORMANCE_ENTITIES[index], table] as const)
	)('%s maps the columns, references and indexes of its table on TypeORM and MikroORM', (_name, entity, table) => {
		const expected = migratedMapping(table);
		expect(typeOrmMapping(dataSource.getMetadata(entity))).toEqual(expected);
		expect(mikroOrmMapping(orm.getMetadata().get(entity.name))).toEqual(expected);
	});

	it('states the rows each unique rule holds for as the migration does', () => {
		for (const [index, table] of TABLES.entries()) {
			const metadata = dataSource.getMetadata(PERFORMANCE_ENTITIES[index]);
			const declared = metadata.indices.filter((entry) => entry.isUnique);
			const migrated = tableIndexes('postgres', table).filter((entry) => entry.unique);
			expect(Object.fromEntries(declared.map((entry) => [entry.name, entry.where]))).toEqual(
				Object.fromEntries(migrated.map((entry) => [entry.name, entry.where?.postgres]))
			);
		}
	});

	it('gives each entity its MikroORM repository', () => {
		for (const entity of PERFORMANCE_ENTITIES) {
			expect(mikroOrmRepository(entity).constructor.name).toBe(`MikroOrm${entity.name}Repository`);
		}
	});

	it('reads through MikroORM every row TypeORM saved', async () => {
		const ids: Record<string, string> = {};
		for (const entity of PERFORMANCE_ENTITIES) {
			const sample = sampleRow(entity.name, ids);
			const repository = typeOrmRepository(entity);
			const saved = await repository.save(repository.create(sample));
			const id = String((saved as Row)['id']);
			ids[entity.name] = id;

			const read = await mikroOrmRepository(entity).findOneOrFail({ id } as never);

			expect({ entity: entity.name, row: pick(read, sample) }).toEqual({ entity: entity.name, row: sample });
		}
	});

	it('reads through TypeORM every row MikroORM saved', async () => {
		const ids: Record<string, string> = {};
		for (const entity of PERFORMANCE_ENTITIES) {
			const sample = sampleRow(entity.name, ids);
			const id = await insertWithMikroOrm(entity, sample);
			ids[entity.name] = id;

			const read = await typeOrmRepository(entity).findOneByOrFail({ id } as never);

			expect({ entity: entity.name, row: pick(read, sample) }).toEqual({ entity: entity.name, row: sample });
		}
	});

	it('gives a goal, a metric, a scale and a template their defaults, whichever ORM writes them', async () => {
		const byName = Object.fromEntries(PERFORMANCE_ENTITIES.map((entity) => [entity.name, entity]));
		const written: Array<[string, Row, Row]> = [
			['GoalPerformance', { goalId: ACME.goalId }, { state: GoalStateEnum.NOT_STARTED, inAlignmentCycle: false }],
			[
				'KeyResultMetric',
				{ kpiId: ACME.kpiId, metric: KeyResultMetricEnum.PAID },
				{ status: KeyResultMetricStatusEnum.OK, lastValue: null }
			],
			['RatingScale', { name: 'Points', points: [], bands: [] }, { isDefault: false }]
		];
		for (const [name, values, defaults] of written) {
			const typeOrm = typeOrmRepository(byName[name]);
			const saved = await typeOrm.save(typeOrm.create({ ...SCOPE, ...values }));
			const read = await typeOrm.findOneByOrFail({ id: (saved as Row)['id'] } as never);
			expect({ name, row: pick(read, defaults) }).toEqual({ name, row: defaults });
			await typeOrm.delete((saved as Row)['id'] as string);

			const id = await insertWithMikroOrm(byName[name], { ...SCOPE, ...values });
			const written = await typeOrm.findOneByOrFail({ id } as never);
			expect({ name, row: pick(written, defaults) }).toEqual({ name, row: defaults });
		}
	});

	it('starts a template at version 1 without competencies, whichever ORM writes it', async () => {
		const byName = Object.fromEntries(PERFORMANCE_ENTITIES.map((entity) => [entity.name, entity]));
		const scaleId = await insertWithMikroOrm(byName['RatingScale'], sampleRow('RatingScale', {}));
		const lists = { scaleId, focusAreas: [], selfCriteria: [], reviewerCriteria: [], responseKinds: [] };
		const typeOrm = typeOrmRepository(byName['ReviewTemplate']);
		const row = { ...SCOPE, ...lists, name: 'Sales' };
		const saved = await typeOrm.save(typeOrm.create(row));
		const id = await insertWithMikroOrm(byName['ReviewTemplate'], { ...row, name: 'Support' });

		const read = await typeOrm.find({ order: { name: 'ASC' } } as never);

		expect(read.map((template) => pick(template, { id: '', version: 0, includeCompetencies: false }))).toEqual([
			{ id: (saved as Row)['id'], version: 1, includeCompetencies: false },
			{ id, version: 1, includeCompetencies: false }
		]);
	});
});
