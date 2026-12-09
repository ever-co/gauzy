/**
 * The kernel barrel boots the whole application graph; the entities read only the entity graph, the decorators,
 * the numeric pipe and the MikroORM repository base, so the barrel is those modules here.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/core/entities/internal'),
	...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
	...jest.requireActual('@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe'),
	...jest.requireActual('@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository')
}));

import { getMetadataArgsStorage } from 'typeorm';

/** A column as both ORMs must read it: its database type, whether it takes a null, and its default. */
interface IColumnShape {
	columnType: string;
	nullable: boolean;
	default?: unknown;
}

interface IDeclaredColumn {
	type?: unknown;
	columnType?: string;
	length?: number;
	precision?: number;
	scale?: number;
	nullable?: boolean;
	default?: unknown;
}

/** An entity class, or one of the abstract classes it inherits its columns from. */
type EntityClass = abstract new (...args: never[]) => unknown;

/** The two members of MikroORM's `MetadataStorage` this spec reads. */
interface IMikroOrmStorage {
	PATH_SYMBOL: symbol;
	getMetadata(className: string, path: string): { properties: Record<string, IDeclaredColumn> };
}

type EntityName = 'TaxRate' | 'TaxRatePart' | 'TaxRegime';

/** The entity classes one module registry defined, and the MikroORM storage their decorators wrote to. */
interface ILoadedEntities {
	classes: Record<EntityName, EntityClass>;
	mikroOrmStorage: IMikroOrmStorage;
}

const ENTITY_FILES: Record<EntityName, string> = {
	TaxRate: './tax-rate/tax-rate.entity',
	TaxRatePart: './tax-rate-part/tax-rate-part.entity',
	TaxRegime: './tax-regime/tax-regime.entity'
};

function nullableVarchar(length: number): IColumnShape {
	return { columnType: `varchar(${length})`, nullable: true };
}

function defaultedVarchar(length: number, value: string): IColumnShape {
	return { columnType: `varchar(${length})`, nullable: false, default: value };
}

function defaultedBoolean(value: boolean): IColumnShape {
	return { columnType: 'boolean', nullable: false, default: value };
}

const NULLABLE_TEXT: IColumnShape = { columnType: 'text', nullable: true };

const PACK_COLUMNS: Array<[string, IColumnShape]> = [
	['sourcePackKey', nullableVarchar(64)],
	['sourcePackVersion', nullableVarchar(32)],
	['isLocallyModified', defaultedBoolean(false)]
];

/**
 * The tax engine's columns, each nullable or with the default that reads as today: a rate is applied to its net,
 * is payable and enabled, a part is fully recoverable, a regime is standard, reportable at the document date and
 * enabled. The migration creates the same columns (`add-tax-engine-columns.spec.ts`).
 */
const COLUMNS: Record<EntityName, Array<[string, IColumnShape]>> = {
	TaxRate: [
		['calculationBasis', defaultedVarchar(24, 'NET')],
		['basisRateCodes', NULLABLE_TEXT],
		['perUnitMeasure', nullableVarchar(16)],
		['distributionKey', nullableVarchar(16)],
		['costTreatment', defaultedVarchar(24, 'PAYABLE')],
		['zeroKind', nullableVarchar(24)],
		['zeroReasonCode', nullableVarchar(64)],
		['isEnabled', defaultedBoolean(true)],
		['supersededById', { columnType: 'uuid', nullable: true }],
		...PACK_COLUMNS
	],
	TaxRatePart: [
		['recoverablePercent', { columnType: 'numeric(9,6)', nullable: false, default: 100 }],
		['legKind', nullableVarchar(24)]
	],
	TaxRegime: [
		['kind', defaultedVarchar(24, 'STANDARD')],
		['taxPointBasis', defaultedVarchar(16, 'DOCUMENT_DATE')],
		['legalMention', NULLABLE_TEXT],
		['defaultForDirection', nullableVarchar(8)],
		['channelIds', NULLABLE_TEXT],
		['isEnabled', defaultedBoolean(true)],
		...PACK_COLUMNS
	]
};

const CASES: Array<[EntityName, string, IColumnShape]> = (Object.keys(COLUMNS) as EntityName[]).flatMap((entity) =>
	COLUMNS[entity].map(([property, shape]): [EntityName, string, IColumnShape] => [entity, property, shape])
);

function sizedType(type: string, declared: IDeclaredColumn): string {
	if (declared.precision !== undefined) {
		return `${type}(${declared.precision},${declared.scale})`;
	}
	if (declared.length !== undefined) {
		return `${type}(${declared.length})`;
	}
	return type;
}

/** A MikroORM custom type (a transformer, a JSON column) states its database type itself. */
function columnTypeOf(declared: IDeclaredColumn): string {
	if (declared.columnType) {
		return declared.columnType;
	}
	if (typeof declared.type === 'string') {
		return sizedType(declared.type, declared);
	}
	return (declared.type as { getColumnType(): string }).getColumnType();
}

function shapeOf(declared: IDeclaredColumn | undefined): IColumnShape | undefined {
	if (!declared) {
		return undefined;
	}
	const shape: IColumnShape = { columnType: columnTypeOf(declared), nullable: declared.nullable === true };
	if (declared.default !== undefined) {
		shape.default = declared.default;
	}
	return shape;
}

/** The entity and the classes it inherits its columns from, as each ORM walks them. */
function inheritanceOf(entity: EntityClass): EntityClass[] {
	const chain: EntityClass[] = [];
	let current: unknown = entity;
	while (typeof current === 'function' && current !== Function.prototype) {
		chain.push(current as EntityClass);
		current = Object.getPrototypeOf(current);
	}
	return chain;
}

function typeOrmShapeOf(entity: EntityClass, property: string): IColumnShape | undefined {
	const chain = inheritanceOf(entity);
	const column = getMetadataArgsStorage().columns.find(
		(args) => chain.includes(args.target as EntityClass) && args.propertyName === property
	);
	return shapeOf(column?.options as IDeclaredColumn);
}

/**
 * MikroORM files a class's metadata under its name and the file its decorators ran in, and keeps an inherited
 * column on the class that declares it, merging it into the entity when it discovers the entity.
 */
function mikroOrmPropertiesOf(entity: EntityClass, storage: IMikroOrmStorage): Record<string, IDeclaredColumn> {
	const declaring = inheritanceOf(entity).filter((type) =>
		Object.prototype.hasOwnProperty.call(type, storage.PATH_SYMBOL)
	);
	const metadata = declaring.map((type) => storage.getMetadata(type.name, Reflect.get(type, storage.PATH_SYMBOL)));
	return Object.assign({}, ...metadata.reverse().map((meta) => meta.properties));
}

/**
 * The decorators register the active ORM's mapping when the class is defined, so each half loads the entities in
 * a fresh module registry under its own `DB_ORM`. Nothing is imported at the top of the file for the same reason:
 * a module the main registry holds would be shared with the isolated one.
 */
async function loadEntities(orm: 'typeorm' | 'mikro-orm'): Promise<ILoadedEntities> {
	const previous = process.env.DB_ORM;
	process.env.DB_ORM = orm;
	let loaded: ILoadedEntities | undefined;
	try {
		await jest.isolateModulesAsync(async () => {
			const classes = {} as Record<EntityName, EntityClass>;
			for (const entity of Object.keys(ENTITY_FILES) as EntityName[]) {
				classes[entity] = require(ENTITY_FILES[entity])[entity];
			}
			loaded = { classes, mikroOrmStorage: require('@mikro-orm/core').MetadataStorage };
		});
	} finally {
		if (previous === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = previous;
		}
	}
	return loaded as ILoadedEntities;
}

describe('tax engine columns of rates, rate parts and regimes', () => {
	let typeOrm: ILoadedEntities;
	let mikroOrm: ILoadedEntities;

	beforeAll(async () => {
		typeOrm = await loadEntities('typeorm');
		mikroOrm = await loadEntities('mikro-orm');
	});

	it.each(CASES)('%s maps %s on TypeORM', (entity, property, shape) => {
		expect(typeOrmShapeOf(typeOrm.classes[entity], property)).toEqual(shape);
	});

	it.each(CASES)('%s maps %s the same way on MikroORM', (entity, property, shape) => {
		const properties = mikroOrmPropertiesOf(mikroOrm.classes[entity], mikroOrm.mikroOrmStorage);

		expect(shapeOf(properties[property])).toEqual(shape);
	});

	it('declares the one default regime per organization and direction as the migration creates it', () => {
		const index = getMetadataArgsStorage().indices.find(
			(args) => args.target === typeOrm.classes.TaxRegime && args.name === 'UQ_tax_regime_org_default_direction'
		);

		expect(index?.columns).toEqual(['organizationId', 'defaultForDirection']);
		expect(index?.unique).toBe(true);
		expect(index?.where).toBe('"defaultForDirection" IS NOT NULL AND "deletedAt" IS NULL');
	});
});
