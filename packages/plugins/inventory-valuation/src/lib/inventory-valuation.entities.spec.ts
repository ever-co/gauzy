/**
 * The valuation entities as TypeORM and MikroORM read their decorators, held against the tables the migrations
 * create, and then written and read through each ORM on those tables: the same columns, references and unique rules,
 * every amount an exact decimal string, every sequence text, every document of JSON an object.
 */
jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').coreStandIn());

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import {
	EntityCaseNamingStrategy,
	EntityProperty,
	MetadataStorage,
	MikroORM,
	ReferenceKind,
	wrap
} from '@mikro-orm/core';
import { ColumnOptions, DataSource, getMetadataArgsStorage } from 'typeorm';
import {
	CycleCountClass,
	IStockClosingOpenLayer,
	IStockCorrectionProposal,
	IStockLayerExplanation,
	LandedCostAllocationBasis,
	LandedCostChargeKind,
	LandedCostStatus,
	LandedCostTargetType,
	StockClosingStatus,
	StockCorrectionKind,
	StockCostOrigin,
	StockIntegrityCheck,
	StockIntegrityFindingStatus,
	StockIntegritySeverity,
	StockValuationKeyScope,
	StockValuationLayerKind,
	StockValuationMethod,
	StockValuationPolicyScope,
	StockValuationPostingState,
	StockValueResetStatus
} from '@gauzy/contracts';
import { INVENTORY_VALUATION_MIGRATIONS } from './database/migrations';
import { VALUATION_LAYER_TABLES } from './database/migrations/1791000086100-CreateValuationLayerTables';
import { LANDED_COST_TABLES } from './database/migrations/1791000086110-CreateLandedCostTables';
import { STOCK_CLOSING_TABLES } from './database/migrations/1791000086120-CreateStockClosingTables';
import { STOCK_INTEGRITY_AND_COUNT_PLAN_TABLES } from './database/migrations/1791000086130-CreateStockIntegrityAndCountPlanTables';
import {
	openSqliteDatabase,
	ORGANIZATION_ID,
	runUp,
	sqliteSchema,
	TENANT_ID,
	VARIANT_ID
} from './database/testing/migration-harness';
import { IValuationTable, ownIndexes } from './database/valuation-tables';

jest.setTimeout(120_000);

type EntityClass = new () => Record<string, unknown>;

interface IIndexShape {
	readonly columns: readonly string[];
	readonly unique: boolean;
	readonly where?: string;
}

/** A property as its decorator states it, before discovery fills in the plural forms. */
type DecoratedProperty = EntityProperty & { joinColumn?: string; columnType?: string };

const TABLES: IValuationTable[] = [
	...VALUATION_LAYER_TABLES,
	...LANDED_COST_TABLES,
	...STOCK_CLOSING_TABLES,
	...STOCK_INTEGRITY_AND_COUNT_PLAN_TABLES
];

/** The entities, loaded with the MikroORM half of every decorator on: it runs only under that ORM. */
async function loadEntities(): Promise<EntityClass[]> {
	process.env['DB_ORM'] = 'mikro-orm';
	const { INVENTORY_VALUATION_ENTITIES } = await import('./inventory-valuation.entities');
	return [...INVENTORY_VALUATION_ENTITIES] as unknown as EntityClass[];
}

function migrationIndexes(table: IValuationTable): Record<string, IIndexShape> {
	return Object.fromEntries(
		ownIndexes('postgres', table).map((index) => [
			index.name,
			{ columns: index.columns, unique: Boolean(index.unique), where: index.where?.postgres }
		])
	);
}

function typeOrmTable(entity: EntityClass): string {
	return String(getMetadataArgsStorage().tables.find((table) => table.target === entity)?.name);
}

function typeOrmColumns(entity: EntityClass): Record<string, ColumnOptions> {
	const columns = getMetadataArgsStorage().columns.filter((column) => column.target === entity);
	return Object.fromEntries(columns.map((column) => [column.propertyName, column.options]));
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
	return MetadataStorage.getMetadataFromDecorator(entity);
}

function mikroOrmProperties(entity: EntityClass): DecoratedProperty[] {
	return Object.values(mikroOrmMetadata(entity).properties) as DecoratedProperty[];
}

/** The columns MikroORM writes: a persisted scalar, or the join column of a many-to-one. */
function mikroOrmColumns(entity: EntityClass): Record<string, DecoratedProperty> {
	const columns: Array<[string, DecoratedProperty]> = [];
	for (const property of mikroOrmProperties(entity)) {
		if (property.kind === ReferenceKind.SCALAR && property.persist !== false) {
			columns.push([property.name, property]);
		}
		if (property.kind === ReferenceKind.MANY_TO_ONE) {
			columns.push([String(property.joinColumn), property]);
		}
	}
	return Object.fromEntries(columns);
}

function mikroOrmIndexes(entity: EntityClass): Record<string, string[]> {
	const indexes = mikroOrmMetadata(entity).indexes;
	return Object.fromEntries(indexes.map((index) => [String(index.name), [...(index.properties as string[])]]));
}

function mikroOrmUniques(entity: EntityClass): string[] {
	return mikroOrmMetadata(entity).uniques.map((unique) => (unique.properties as string[]).join(', '));
}

/** A row of one table, with the rows it belongs to by relation. */
interface IFixtureRow {
	readonly entity: string;
	readonly id: string;
	readonly values: Record<string, unknown>;
	/** Relation by property name, and the id of the row it names. */
	readonly references?: Record<string, string>;
}

const AT = new Date('2026-01-05T10:00:00.123Z');
const KEY = { keyHash: 'acme-main', variantId: VARIANT_ID, warehouseId: '6e000000-0000-4000-8000-0000000000a1' };

const [LAYER_IN, LAYER_OUT, LANDED_COST, TARGET, CHARGE, CLOSING, PLAN] = Array.from({ length: 7 }, () => randomUUID());

const EXPLANATION: IStockLayerExplanation = {
	method: StockValuationMethod.FIFO,
	costOrigin: StockCostOrigin.SOURCE_DOCUMENT
};

const OPEN_LAYERS: IStockClosingOpenLayer[] = [{ layerId: LAYER_IN, remainingQuantity: '6', remainingValue: '30' }];

const PROPOSAL: IStockCorrectionProposal = {
	kind: StockCorrectionKind.RECALCULATE,
	summary: 'Replay the key from its first layer',
	movementCount: 2,
	layerCount: 1,
	effects: { changedOutflows: [], totalChange: '1.25', currency: 'EUR', postings: [] }
};

const ROWS: IFixtureRow[] = [
	{
		entity: 'StockValuationPolicy',
		id: randomUUID(),
		values: {
			scope: StockValuationPolicyScope.ITEM,
			subjectKey: VARIANT_ID,
			variantId: VARIANT_ID,
			method: StockValuationMethod.MOVING_AVERAGE,
			keyScope: StockValuationKeyScope.ORGANIZATION,
			allowNegative: true,
			allowNegativeLots: null
		}
	},
	{
		entity: 'StockStandardCost',
		id: randomUUID(),
		values: { variantId: VARIANT_ID, unitCost: '10.123456', currency: 'EUR', effectiveFrom: AT, appliedAt: null }
	},
	{
		entity: 'StockValuationKey',
		id: randomUUID(),
		values: {
			...KEY,
			value: '30.5',
			unitCost: '5.083333',
			lastOccurredAt: AT,
			lastSequence: '42',
			recalculateFrom: null,
			version: 3
		}
	},
	{
		entity: 'StockValuationLayer',
		id: LAYER_IN,
		values: {
			...KEY,
			kind: StockValuationLayerKind.MOVEMENT,
			movementId: LAYER_IN,
			movementKey: `${LAYER_IN}:acme-main`,
			occurredAt: AT,
			sequence: '41',
			quantity: '10',
			unitCost: '5',
			value: '50',
			currency: 'EUR',
			keyValueAfter: '50',
			keyUnitCostAfter: '5',
			carriedForward: false,
			postingState: StockValuationPostingState.NOT_POSTED,
			explanation: EXPLANATION
		}
	},
	{
		entity: 'StockValuationLayer',
		id: LAYER_OUT,
		values: {
			...KEY,
			kind: StockValuationLayerKind.MOVEMENT,
			movementKey: null,
			occurredAt: AT,
			sequence: '42',
			quantity: '-4',
			unitCost: '5',
			value: '-20',
			currency: 'EUR',
			keyValueAfter: '30',
			keyUnitCostAfter: '5',
			carriedForward: true,
			postingState: StockValuationPostingState.POSTED,
			explanation: null
		}
	},
	{
		entity: 'StockLayerConsumption',
		id: randomUUID(),
		values: { quantity: '4', unitCost: '5', value: '20' },
		references: { outLayer: LAYER_OUT, inLayer: LAYER_IN }
	},
	{
		entity: 'StockLayerRemaining',
		id: randomUUID(),
		values: {
			keyHash: 'acme-main',
			occurredAt: AT,
			sequence: '41',
			remainingQuantity: '6',
			remainingValue: '30',
			version: 1
		},
		references: { inLayer: LAYER_IN }
	},
	{
		entity: 'LandedCostDocument',
		id: LANDED_COST,
		values: {
			number: 'LC-1',
			status: LandedCostStatus.DRAFT,
			occurredAt: AT,
			currency: 'EUR',
			totalAmount: '100.5',
			note: 'Freight of the January shipment'
		}
	},
	{
		entity: 'LandedCostTarget',
		id: TARGET,
		values: {
			targetType: LandedCostTargetType.GOODS_RECEIPT_LINE,
			targetLineId: VARIANT_ID,
			variantId: VARIANT_ID,
			quantity: '10',
			value: '50',
			weight: '2.25',
			volume: null,
			manualShare: null
		},
		references: { landedCost: LANDED_COST }
	},
	{
		entity: 'LandedCostCharge',
		id: CHARGE,
		values: {
			kind: LandedCostChargeKind.FREIGHT,
			amount: '100.5',
			currency: 'USD',
			rate: '0.9123456789',
			basis: LandedCostAllocationBasis.WEIGHT,
			billLineId: VARIANT_ID,
			openBillLineId: VARIANT_ID,
			affectsValuation: false
		},
		references: { landedCost: LANDED_COST }
	},
	{
		entity: 'LandedCostAllocation',
		id: randomUUID(),
		values: { amount: '100.5', layerId: null },
		references: { charge: CHARGE, target: TARGET }
	},
	{
		entity: 'StockClosing',
		id: CLOSING,
		values: {
			periodFrom: '2026-01-01',
			periodTo: '2026-01-31',
			status: StockClosingStatus.CLOSED,
			keyCount: 1,
			totalValue: '30',
			ledgerDifference: '-0.01'
		}
	},
	{
		entity: 'StockClosingBalance',
		id: randomUUID(),
		values: {
			...KEY,
			quantity: '6',
			value: '30',
			unitCost: '5',
			openLayers: OPEN_LAYERS
		},
		references: { closing: CLOSING }
	},
	{
		entity: 'StockValueReset',
		id: randomUUID(),
		values: {
			...KEY,
			number: 'SVR-1',
			effectiveAt: AT,
			currentValue: '30',
			expectedValue: '31.25',
			status: StockValueResetStatus.DRAFT
		}
	},
	{
		entity: 'StockIntegrityFinding',
		id: randomUUID(),
		values: {
			check: StockIntegrityCheck.KEY_VALUE_VS_LAYERS,
			severity: StockIntegritySeverity.ERROR,
			subjectKey: 'acme-main',
			expected: '31.25',
			actual: '30',
			difference: '-1.25',
			firstSeenAt: AT,
			lastSeenAt: AT,
			status: StockIntegrityFindingStatus.OPEN,
			proposal: PROPOSAL
		}
	},
	{
		entity: 'CycleCountPlan',
		id: PLAN,
		values: {
			warehouseId: KEY.warehouseId,
			thresholds: { A: 80, B: 95 },
			frequencyDays: { A: 30, B: 90, C: 180 },
			tolerance: { A: 1, B: 2, C: 5 },
			blind: false,
			lastRunAt: AT
		}
	},
	{
		entity: 'CycleCountClassAssignment',
		id: randomUUID(),
		values: {
			variantId: VARIANT_ID,
			class: CycleCountClass.A,
			consumptionValue: '1200.75',
			computedAt: AT,
			nextCountDue: '2026-02-04'
		},
		references: { plan: PLAN }
	}
];

const OWNER = { tenantId: TENANT_ID, organizationId: ORGANIZATION_ID };

describe('the stock valuation entities', () => {
	const previousOrm = process.env['DB_ORM'];
	let entities: EntityClass[];
	/** Each entity with the table its migration creates. */
	let mapped: Array<{ name: string; entity: EntityClass; table: IValuationTable }>;

	beforeAll(async () => {
		entities = await loadEntities();
		mapped = TABLES.map((table) => {
			const entity = entities.find((candidate) => typeOrmTable(candidate) === table.name);
			if (!entity) {
				throw new Error(`No entity maps ${table.name}.`);
			}
			return { name: entity.name, entity, table };
		});
	});

	afterAll(() => {
		if (previousOrm === undefined) {
			delete process.env['DB_ORM'];
			return;
		}
		process.env['DB_ORM'] = previousOrm;
	});

	const entityOf = (row: IFixtureRow): EntityClass => {
		const entity = entities.find((candidate) => candidate.name === row.entity);
		if (!entity) {
			throw new Error(`The plugin lists no ${row.entity}.`);
		}
		return entity;
	};

	it('map one table each on both ORMs, the sixteen the migrations create', () => {
		expect(mapped).toHaveLength(16);
		expect(entities).toHaveLength(16);
		for (const { name, entity, table } of mapped) {
			expect({ name, table: mikroOrmMetadata(entity).tableName }).toEqual({ name, table: table.name });
		}
	});

	it('map every column of the table on both ORMs, each taking a null where the table does', () => {
		for (const { name, entity, table } of mapped) {
			const expected = Object.fromEntries(table.columns.map((column) => [column.name, column.nullable === true]));
			const typeOrm = Object.entries(typeOrmColumns(entity)).map(([column, options]) => [
				column,
				options.nullable === true
			]);
			const mikroOrm = Object.entries(mikroOrmColumns(entity)).map(([column, property]) => [
				column,
				property.nullable === true
			]);
			expect({ name, typeOrm: Object.fromEntries(typeOrm) }).toEqual({ name, typeOrm: expected });
			expect({ name, mikroOrm: Object.fromEntries(mikroOrm) }).toEqual({ name, mikroOrm: expected });
		}
	});

	it('give each text the length of its column, and each default its value', () => {
		for (const { name, entity, table } of mapped) {
			const options = typeOrmColumns(entity);
			for (const column of table.columns) {
				const length = /^varchar\((\d+)\)$/.exec(column.type.sqlite)?.[1];
				const label = `${name}.${column.name}`;
				expect({ label, length: options[column.name].length }).toEqual({
					label,
					length: length === undefined ? undefined : Number(length)
				});
				expect({ label, default: options[column.name].default }).toEqual({ label, default: column.default });
			}
		}
	});

	it('give each decimal the precision and scale of its column on both ORMs', () => {
		const decimals = mapped.flatMap(({ name, entity, table }) =>
			table.columns
				.filter((column) => column.type.postgres.startsWith('numeric'))
				.map((column) => ({ label: `${name}.${column.name}`, entity, column }))
		);
		expect(decimals.length).toBeGreaterThan(30);
		for (const { label, entity, column } of decimals) {
			const options = typeOrmColumns(entity)[column.name];
			expect({ label, type: `${options.type}(${options.precision},${options.scale})` }).toEqual({
				label,
				type: column.type.postgres
			});
			expect({ label, type: mikroOrmColumns(entity)[column.name].columnType }).toEqual({
				label,
				type: column.type.postgres
			});
		}
	});

	it('remove a row with the row it belongs to, as the foreign keys do', () => {
		for (const { name, entity, table } of mapped) {
			const expected = Object.fromEntries((table.foreignKeys ?? []).map((key) => [key.column, key.onDelete]));
			expect({ name, typeOrm: typeOrmReferences(entity) }).toEqual({ name, typeOrm: expected });
			const mikroOrm = mikroOrmProperties(entity)
				.filter((property) => property.kind === ReferenceKind.MANY_TO_ONE)
				.map((property) => [String(property.joinColumn), property.deleteRule?.toUpperCase()]);
			expect({ name, mikroOrm: Object.fromEntries(mikroOrm) }).toEqual({ name, mikroOrm: expected });
		}
	});

	it('declare the indexes and unique rules of the table, with the rows each rule holds for', () => {
		for (const { name, entity, table } of mapped) {
			const expected = migrationIndexes(table);
			expect({ name, typeOrm: typeOrmIndexes(entity) }).toEqual({ name, typeOrm: expected });
			const columns = Object.entries(expected).map(([index, shape]) => [index, shape.columns]);
			expect({ name, mikroOrm: mikroOrmIndexes(entity) }).toEqual({
				name,
				mikroOrm: Object.fromEntries(columns)
			});
			const uniques = Object.values(expected).filter((index) => index.unique);
			expect({ name, uniques: mikroOrmUniques(entity).sort() }).toEqual({
				name,
				uniques: uniques.map((index) => index.columns.join(', ')).sort()
			});
		}
	});

	it('carry a sequence larger than a number holds as the text PostgreSQL answers', () => {
		const largest = '9223372036854775807';
		const sequences = mapped.flatMap(({ name, entity, table }) =>
			table.columns
				.filter((column) => column.type.postgres === 'bigint')
				.map((column) => ({ label: `${name}.${column.name}`, options: typeOrmColumns(entity)[column.name] }))
		);
		expect(sequences.map((sequence) => sequence.label).sort()).toEqual([
			'StockLayerRemaining.sequence',
			'StockValuationKey.lastSequence',
			'StockValuationLayer.sequence'
		]);
		for (const { options } of sequences) {
			const transformer = options.transformer as { from(value: unknown): unknown; to(value: unknown): unknown };
			expect(transformer.to(largest)).toBe(largest);
			expect(transformer.from(largest)).toBe(largest);
		}
	});

	describe('through TypeORM, on the migrated tables', () => {
		let dataSource: DataSource;

		beforeAll(async () => {
			dataSource = await openSqliteDatabase(entities);
			await runUp(dataSource, INVENTORY_VALUATION_MIGRATIONS.slice(0, 4));
			for (const row of ROWS) {
				await dataSource.getRepository(entityOf(row)).insert({ id: row.id, ...OWNER, ...columnValues(row) });
			}
		});

		afterAll(async () => {
			await dataSource?.destroy();
		});

		/** The values as TypeORM takes and answers them: a relation by the id in its join column. */
		function columnValues(row: IFixtureRow): Record<string, unknown> {
			const references = Object.entries(row.references ?? {}).map(([relation, id]) => [`${relation}Id`, id]);
			return { ...row.values, ...Object.fromEntries(references) };
		}

		it('read back every value of each entity as it was saved', async () => {
			for (const row of ROWS) {
				const loaded = await dataSource.getRepository(entityOf(row)).findOneByOrFail({ id: row.id });

				expect({ entity: row.entity, ...loaded }).toMatchObject({
					entity: row.entity,
					...OWNER,
					...columnValues(row)
				});
			}
		});

		it('refuse to change or soft delete a layer or a consumption, and update what is left of a layer', async () => {
			for (const row of ROWS.filter(({ entity }) => /Layer(Consumption)?$/.test(entity))) {
				const repository = dataSource.getRepository(entityOf(row));
				await expect(repository.update({ id: row.id }, { value: '1' })).rejects.toThrow(/is append-only/);
				await expect(repository.softDelete({ id: row.id })).rejects.toThrow(/is append-only/);
				await expect(repository.delete({ id: row.id })).rejects.toThrow(/is append-only/);
			}
			const remaining = ROWS.find((row) => row.entity === 'StockLayerRemaining') as IFixtureRow;
			const repository = dataSource.getRepository(entityOf(remaining));

			await repository.update({ id: remaining.id }, { remainingQuantity: '0', remainingValue: '0', version: 2 });

			expect(await repository.findOneByOrFail({ id: remaining.id })).toMatchObject({
				remainingQuantity: '0',
				remainingValue: '0',
				version: 2
			});
		});

		it('load a landed cost with its targets and charges', async () => {
			const row = ROWS.find((candidate) => candidate.entity === 'LandedCostDocument') as IFixtureRow;

			const loaded = await dataSource
				.getRepository(entityOf(row))
				.findOneOrFail({ where: { id: LANDED_COST }, relations: { targets: true, charges: true } });

			expect(loaded).toMatchObject({ targets: [{ id: TARGET }], charges: [{ id: CHARGE }] });
		});
	});

	describe('through MikroORM, on the migrated tables', () => {
		let orm: MikroORM;

		beforeAll(async () => {
			const migrated = await openSqliteDatabase();
			await runUp(migrated, INVENTORY_VALUATION_MIGRATIONS.slice(0, 4));
			const schema = Object.values(await sqliteSchema(migrated));
			await migrated.destroy();

			orm = await MikroORM.init({
				driver: BetterSqliteDriver,
				dbName: ':memory:',
				entities,
				namingStrategy: EntityCaseNamingStrategy,
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});
			const connection = orm.em.getConnection();
			const tablesFirst = [...schema].sort((left, right) => rank(left) - rank(right));
			for (const statement of tablesFirst) {
				await connection.execute(statement);
			}
			await connection.execute(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT_ID]);
			await connection.execute(`INSERT INTO "organization" ("id", "tenantId") VALUES (?, ?)`, [
				ORGANIZATION_ID,
				TENANT_ID
			]);
			for (const row of ROWS) {
				const em = orm.em.fork();
				const values = { id: row.id, ...OWNER, ...row.values, ...row.references };
				em.persist(em.create(entityOf(row), values as never));
				await em.flush();
			}
		});

		afterAll(async () => {
			await orm?.close(true);
		});

		/** A table comes before the indexes and triggers on it. */
		function rank(statement: string): number {
			return statement.startsWith('CREATE TABLE') ? 0 : 1;
		}

		it('read back every value of each entity as it was saved', async () => {
			for (const row of ROWS) {
				const loaded = await orm.em.fork().findOneOrFail(entityOf(row), { id: row.id } as never);

				expect({ entity: row.entity, ...wrap(loaded).toPOJO() }).toMatchObject({
					entity: row.entity,
					...OWNER,
					...row.values,
					...row.references
				});
			}
		});

		it('refuse to change a layer, and update what is left of it', async () => {
			const layer = ROWS.find((row) => row.id === LAYER_IN) as IFixtureRow;
			const remaining = ROWS.find((row) => row.entity === 'StockLayerRemaining') as IFixtureRow;
			const em = orm.em.fork();

			const change = em.nativeUpdate(entityOf(layer), { id: layer.id } as never, { value: '1' } as never);
			await expect(change).rejects.toThrow(/is append-only/);
			const updated = await em.nativeUpdate(
				entityOf(remaining),
				{ id: remaining.id } as never,
				{ remainingQuantity: '0' } as never
			);

			expect(updated).toBe(1);
		});
	});
});
