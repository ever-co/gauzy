import '../core/entities/internal';

import { getMetadataArgsStorage } from 'typeorm';
// Imported before any case changes `DB_ORM`, so this registry holds the TypeORM mapping.
import { TaxLine } from './tax-line.entity';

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

const NULLABLE_UUID: IColumnShape = { columnType: 'uuid', nullable: true };
const NULLABLE_AMOUNT: IColumnShape = { columnType: 'numeric(20,6)', nullable: true };
const NULLABLE_TEXT: IColumnShape = { columnType: 'text', nullable: true };

/**
 * The tax engine's columns on the kernel's tax ledger, and the owner type widened so `PURCHASE_ORDER_LINE` (19
 * characters) fits. Every new column but `isManual` is nullable, and `isManual` defaults to false, so a line written
 * the way carts and orders write one today reads as it always did.
 */
const COLUMNS: Array<[string, IColumnShape]> = [
	['ownerType', { columnType: 'varchar(24)', nullable: false, default: 'CART_LINE' }],
	['documentType', { columnType: 'varchar(48)', nullable: true }],
	['documentId', NULLABLE_UUID],
	['lineKind', { columnType: 'varchar(16)', nullable: true }],
	['zeroKind', { columnType: 'varchar(24)', nullable: true }],
	['organizationCurrency', { columnType: 'varchar(3)', nullable: true }],
	['organizationBaseAmount', NULLABLE_AMOUNT],
	['organizationAmount', NULLABLE_AMOUNT],
	['nonRecoverableAmount', NULLABLE_AMOUNT],
	['costAmount', NULLABLE_AMOUNT],
	['exchangeRate', { columnType: 'numeric(20,10)', nullable: true }],
	['ledgerAccountId', NULLABLE_UUID],
	['isManual', { columnType: 'boolean', nullable: false, default: false }],
	['overriddenById', NULLABLE_UUID],
	['overrideReason', NULLABLE_TEXT],
	['trace', NULLABLE_TEXT]
];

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

function typeOrmShapeOf(property: string): IColumnShape | undefined {
	const column = getMetadataArgsStorage().columns.find(
		(args) => args.target === TaxLine && args.propertyName === property
	);
	return shapeOf(column?.options as IDeclaredColumn);
}

/**
 * The decorators register the active ORM's mapping when the class is defined, so the MikroORM half loads the entity
 * graph again in a fresh module registry with `DB_ORM=mikro-orm`.
 */
async function mikroOrmTaxLine(): Promise<{
	properties: Record<string, IDeclaredColumn>;
	indexes: Array<{ name?: string }>;
}> {
	const previous = process.env.DB_ORM;
	process.env.DB_ORM = 'mikro-orm';
	let entity: { properties: Record<string, IDeclaredColumn>; indexes: Array<{ name?: string }> } | undefined;
	try {
		await jest.isolateModulesAsync(async () => {
			require('../core/entities/internal');
			const { MetadataStorage } = require('@mikro-orm/core');
			const metadata = Object.values(MetadataStorage.getMetadata()) as Array<typeof entity>;
			entity = metadata.find((meta) => meta?.properties?.documentType && meta.properties.ownerId);
		});
	} finally {
		if (previous === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = previous;
		}
	}
	return entity as NonNullable<typeof entity>;
}

describe('TaxLine tax engine columns', () => {
	let mikroOrm: Awaited<ReturnType<typeof mikroOrmTaxLine>>;

	beforeAll(async () => {
		mikroOrm = await mikroOrmTaxLine();
	});

	it.each(COLUMNS)('maps %s the same way on TypeORM', (property, shape) => {
		expect(typeOrmShapeOf(property)).toEqual(shape);
	});

	it.each(COLUMNS)('maps %s the same way on MikroORM', (property, shape) => {
		expect(shapeOf(mikroOrm.properties[property])).toEqual(shape);
	});

	it('indexes the lines of a document on both ORMs, leaving out the lines that name none', () => {
		const typeOrmIndex = getMetadataArgsStorage().indices.find(
			(index) => index.target === TaxLine && index.name === 'IDX_tax_line_document'
		);

		expect(typeOrmIndex?.columns).toEqual(['tenantId', 'organizationId', 'documentType', 'documentId']);
		expect(typeOrmIndex?.where).toBe('"documentId" IS NOT NULL');
		expect(mikroOrm.indexes.map((index) => index.name)).toContain('IDX_tax_line_document');
	});
});
