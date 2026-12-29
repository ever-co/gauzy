/**
 * The document and the line a stock hold belongs to, against a real database holding two tenants.
 *
 * Both are plain columns, because the tables they name belong to packages that may not be installed, so no check of the
 * platform saw them: `/stock-reservations` and `createStockReservation` stored the cart, the order or the line of
 * another tenant as given. The reference type of the hold says which table each one is of.
 *
 * The service, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give.
 */
const mockCaller = { tenantId: 'tenant-a' as string | null };

jest.mock('@gauzy/core', () => {
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		async update(criteria: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(criteria, partial);
		}

		async findOneByIdString(rowId: string): Promise<any> {
			return this.typeOrmRepository.findOneBy({ id: rowId });
		}
	}

	return {
		...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
		assertPlainReferencesNotForeign,
		TenantAwareCrudService,
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		TenantOrganizationBaseDTO: class {},
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMManyToOne: decorator,
		MultiORMOneToMany: decorator,
		JsonColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		BaseEvent: class {},
		EventBus: class {},
		Product: class Product {},
		ProductVariant: class ProductVariant {},
		Warehouse: class Warehouse {},
		WarehouseProduct: class WarehouseProduct {},
		WarehouseProductVariant: class WarehouseProductVariant {},
		User: class User {},
		Sequence: class Sequence {},
		RequestContext: {
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => 'organization-a'
		}
	};
});
jest.mock('@gauzy/config', () => jest.requireActual('@gauzy/config/src/lib/database-helpers'));

import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { ProductVariant, Warehouse } from '@gauzy/core';
import { StockReservationReferenceType, StockReservationStatus } from './inventory.enums';
import { STOCK_RESERVATION_REFERENCES } from './inventory.references';
import { StockReservation } from './stock-reservation/stock-reservation.entity';
import { StockReservationService } from './stock-reservation/stock-reservation.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const number: EntitySchemaColumnOptions = { type: 'int', nullable: true };
const scope = { tenantId: text, organizationId: text };

const documentTables = Object.values(STOCK_RESERVATION_REFERENCES).flatMap((tables) => Object.values(tables));

const schemas = [
	...documentTables.map(
		(tableName) => new EntitySchema<any>({ name: tableName, tableName, columns: { id, ...scope } })
	),
	new EntitySchema<any>({ name: 'Warehouse', target: Warehouse, tableName: 'warehouse', columns: { id, ...scope } }),
	new EntitySchema<any>({
		name: 'ProductVariant',
		target: ProductVariant,
		tableName: 'product_variant',
		columns: { id, ...scope }
	}),
	new EntitySchema<any>({
		name: 'StockReservation',
		target: StockReservation,
		tableName: 'stock_reservation',
		columns: {
			id,
			...scope,
			variantId: text,
			warehouseId: text,
			quantity: number,
			status: text,
			referenceType: text,
			referenceId: text,
			lineId: text
		}
	})
];

describe('A stock hold belongs only to a document the tenant may use', () => {
	let dataSource: DataSource;
	let reservations: StockReservationService;
	let held: { warehouseId: string; variantId: string; productId: string; quantity: number };

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;

	const columns = Object.values(StockReservationReferenceType).flatMap((referenceType) =>
		(['referenceId', 'lineId'] as const).map((column) => ({
			referenceType,
			column,
			table: STOCK_RESERVATION_REFERENCES[referenceType][column]
		}))
	);

	const writes = columns.flatMap(({ referenceType, column, table }) => [
		{
			name: `the ${column} of a ${referenceType} hold`,
			column,
			table,
			write: async (value: string) => reservations.reserve({ ...held, referenceType, [column]: value } as any)
		},
		{
			name: `the changed ${column} of a ${referenceType} hold`,
			column,
			table,
			write: async (value: string) => {
				const hold = await rows('StockReservation').save({ tenantId: 'tenant-a', referenceType });

				return reservations.update(hold.id, { [column]: value });
			}
		}
	]);

	const stored = async (column: string) =>
		(await rows('StockReservation').find()).map((row: any) => row[column]).filter(Boolean);

	beforeEach(async () => {
		mockCaller.tenantId = 'tenant-a';
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();

		const levels: any = { applyMovement: async () => ({}) };
		reservations = new StockReservationService(rows('StockReservation'), undefined as any, levels);
		jest.spyOn(reservations as any, 'findLevel').mockResolvedValue(undefined);
		jest.spyOn(reservations as any, 'assertAvailable').mockReturnValue(undefined);

		const owner = { tenantId: 'tenant-a', organizationId: 'organization-a' };
		const warehouse = await rows('Warehouse').save({ ...owner });
		const variant = await rows('ProductVariant').save({ ...owner });
		held = { warehouseId: warehouse.id, variantId: variant.id, productId: 'product-1', quantity: 1 };
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses a row of another tenant as $name', async ({ table, column, write }) => {
		const foreign = await rows(table).save({ tenantId: 'tenant-b' });

		await expect(write(foreign.id)).rejects.toThrow('A related record belongs to another tenant');

		expect(await stored(column)).toEqual([]);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores a row of $tenantId as $name', async ({ table, column, tenantId, write }) => {
		const row = await rows(table).save({ tenantId });

		await write(row.id);

		expect(await stored(column)).toEqual([row.id]);
	});

	it('checks nothing when no tenant is calling', async () => {
		const foreign = await rows('order').save({ tenantId: 'tenant-b' });
		mockCaller.tenantId = null;

		await reservations.reserve({
			...held,
			referenceType: StockReservationReferenceType.ORDER,
			referenceId: foreign.id
		});

		expect(await stored('referenceId')).toEqual([foreign.id]);
	});

	it('lets a hold that already names a row of another tenant be changed otherwise', async () => {
		const foreign = await rows('order').save({ tenantId: 'tenant-b' });
		const hold = await rows('StockReservation').save({
			tenantId: 'tenant-a',
			referenceType: StockReservationReferenceType.ORDER,
			referenceId: foreign.id,
			status: StockReservationStatus.ACTIVE
		});

		await reservations.update(hold.id, { organizationId: 'organization-a' });

		expect((await rows('StockReservation').findOneBy({ id: hold.id })).organizationId).toBe('organization-a');
	});
});
