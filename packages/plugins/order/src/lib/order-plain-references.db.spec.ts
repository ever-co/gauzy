/**
 * What the rows of an order point at without a relation, against a real database holding two tenants.
 *
 * The product, variant, seller, tax class, location and subscription of a line, the shipping option of a delivery
 * choice and the address book entry an address was copied from are no relations, so no check of the platform saw them:
 * `/order-lines`, `/order-shipping-methods`, `/order-addresses` and the actions of an order change stored a row of
 * another tenant in one as given.
 *
 * The services, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give.
 */
const mockCaller = { tenantId: 'tenant-a' as string | null };

jest.mock('@gauzy/plugin-cart', () => ({
	TotalsCalculator: jest.requireActual('@gauzy/plugin-cart/src/lib/totals/totals-calculator').TotalsCalculator
}));

jest.mock('@gauzy/core', () => {
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(criteria: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(criteria, partial);
		}

		async findOneByIdString(rowId: string): Promise<any> {
			return this.typeOrmRepository.findOneBy({ id: rowId });
		}

		async find(options: any): Promise<any[]> {
			return this.typeOrmRepository.find(options);
		}

		async findAll(options: any): Promise<any> {
			const items = await this.typeOrmRepository.find(options);

			return { items, total: items.length };
		}
	}

	return {
		assertPlainReferencesNotForeign,
		...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
		getORMType: () => 'typeorm',
		parseEntityVersion: jest.requireActual('@gauzy/core/src/lib/concurrency/version.util').parseEntityVersion,
		TenantAwareCrudService,
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMOneToMany: decorator,
		MultiORMManyToOne: decorator,
		JsonColumn: decorator,
		VersionedColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		AdjustmentService: class {},
		TaxLineService: class {},
		SequenceService: class {},
		RequestContext: {
			currentUserId: () => null,
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => 'organization-a'
		}
	};
});

import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { OrderChangeActionType, OrderChangeType } from '@gauzy/contracts';
import { OrderAddressService } from './order-address/order-address.service';
import { OrderChangeService } from './order-change/order-change.service';
import { OrderLineService } from './order-line/order-line.service';
import { OrderShippingMethodService } from './order-shipping-method/order-shipping-method.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };

const schema = (name: string, tableName: string, columns: string[] = []) =>
	new EntitySchema<any>({
		name,
		tableName,
		columns: {
			id,
			tenantId: text,
			organizationId: text,
			...Object.fromEntries(columns.map((column) => [column, text]))
		}
	});

const lineReferences = [
	{ column: 'productId', names: 'Product' },
	{ column: 'variantId', names: 'ProductVariant' },
	{ column: 'sellerId', names: 'Seller' },
	{ column: 'taxCategoryId', names: 'TaxCategory' },
	{ column: 'warehouseId', names: 'Warehouse' },
	{ column: 'subscriptionId', names: 'Subscription' }
];
const shippingReferences = [
	{ column: 'shippingOptionId', names: 'ShippingOption' },
	{ column: 'taxCategoryId', names: 'TaxCategory' }
];
const addressReferences = [{ column: 'sourceAddressId', names: 'Address' }];
const columnsOf = (references: { column: string }[]) => ['orderId', ...references.map(({ column }) => column)];

const schemas = [
	schema('Product', 'product'),
	schema('ProductVariant', 'product_variant'),
	schema('Seller', 'seller'),
	schema('TaxCategory', 'tax_category'),
	schema('Warehouse', 'warehouse'),
	schema('Subscription', 'subscription'),
	schema('ShippingOption', 'shipping_option'),
	schema('Address', 'address'),
	schema('Order', 'order', ['status', 'version']),
	schema('OrderChange', 'order_change', ['orderId', 'changeType', 'status']),
	schema('OrderLine', 'order_line', columnsOf(lineReferences)),
	schema('OrderShippingMethod', 'order_shipping_method', columnsOf(shippingReferences)),
	schema('OrderAddress', 'order_address', columnsOf(addressReferences))
];

describe('The rows of an order point only at rows the tenant may use', () => {
	let dataSource: DataSource;
	let changes: OrderChangeService;
	let services: Record<string, any>;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;

	const targets = [
		...lineReferences.map((reference) => ({ ...reference, table: 'OrderLine' })),
		...shippingReferences.map((reference) => ({ ...reference, table: 'OrderShippingMethod' })),
		...addressReferences.map((reference) => ({ ...reference, table: 'OrderAddress' }))
	];

	const writes = targets.flatMap(({ table, column, names }) => [
		{
			name: `the ${column} of a new ${table}`,
			table,
			column,
			names,
			write: async (value: string) => services[table].create({ orderId: 'order-1', [column]: value })
		},
		{
			name: `the changed ${column} of a ${table}`,
			table,
			column,
			names,
			write: async (value: string) => {
				const row = await rows(table).save({ tenantId: 'tenant-a', orderId: 'order-1' });

				return services[table].update(row.id, { [column]: value });
			}
		}
	]);

	const stored = async (table: string, column: string) =>
		(await rows(table).find()).map((row: any) => row[column]).filter(Boolean);

	const actions = [
		...lineReferences.slice(0, 5).map(({ column, names }) => ({
			action: OrderChangeActionType.ITEM_ADD,
			column,
			names,
			detailsOf: (value: string) => ({ [column]: value })
		})),
		{
			action: OrderChangeActionType.ITEM_UPDATE,
			column: 'warehouseId',
			names: 'Warehouse',
			detailsOf: (value: string) => ({ orderLineId: 'line-1', warehouseId: value })
		},
		...shippingReferences.map(({ column, names }) => ({
			action: OrderChangeActionType.SHIPPING_ADD,
			column,
			names,
			detailsOf: (value: string) => ({ [column]: value })
		})),
		{
			action: OrderChangeActionType.ADDRESS_UPDATE,
			column: 'sourceAddressId',
			names: 'Address',
			detailsOf: (value: string) => ({ address: { sourceAddressId: value } })
		}
	];

	beforeEach(async () => {
		mockCaller.tenantId = 'tenant-a';
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();

		const none: any = undefined;
		const lines = new OrderLineService(rows('OrderLine'), none, rows('Order'));
		const shippingMethods = new OrderShippingMethodService(rows('OrderShippingMethod'), none);
		const addresses = new OrderAddressService(rows('OrderAddress'), none);
		const written = { create: jest.fn(async () => undefined), update: jest.fn(async () => undefined) };

		services = { OrderLine: lines, OrderShippingMethod: shippingMethods, OrderAddress: addresses };
		changes = new OrderChangeService(
			rows('OrderChange'),
			none,
			rows('Order'),
			written as any,
			lines,
			shippingMethods,
			addresses,
			none,
			none,
			{ record: async () => undefined } as any,
			{ recompute: async () => ({}) } as any,
			none,
			none
		);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses a row of another tenant as $name', async ({ table, column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });

		await expect(write(foreign.id)).rejects.toThrow('A related record belongs to another tenant');

		expect(await stored(table, column)).toEqual([]);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores a row of $tenantId as $name', async ({ table, column, names, tenantId, write }) => {
		const row = await rows(names).save({ tenantId });

		await write(row.id);

		expect(await stored(table, column)).toEqual([row.id]);
	});

	it.each(writes)('checks nothing for $name when no tenant is calling', async ({ table, column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });
		mockCaller.tenantId = null;

		await write(foreign.id);

		expect(await stored(table, column)).toEqual([foreign.id]);
	});

	describe('through a change of the order', () => {
		const requestOf = async (action: OrderChangeActionType, details: object) => {
			const order = await rows('Order').save({
				tenantId: 'tenant-a',
				organizationId: 'organization-a',
				status: 'PENDING',
				version: '1'
			});

			return changes.create({
				orderId: order.id,
				changeType: OrderChangeType.EDIT,
				actions: [{ action, details }]
			} as any);
		};

		it.each(actions)('refuses to request $action with the $column of another tenant', async (stated) => {
			const foreign = await rows(stated.names).save({ tenantId: 'tenant-b' });

			await expect(requestOf(stated.action, stated.detailsOf(foreign.id))).rejects.toThrow(
				'A related record belongs to another tenant'
			);

			expect(await rows('OrderChange').count()).toBe(0);
		});

		it.each(actions)('accepts $action with a $column of the tenant', async (stated) => {
			const own = await rows(stated.names).save({ tenantId: 'tenant-a' });

			await requestOf(stated.action, stated.detailsOf(own.id));

			expect(await rows('OrderChange').count()).toBe(1);
		});

		it('applies no action of a change when a later one names a row of another tenant', async () => {
			const own = await rows('ProductVariant').save({ tenantId: 'tenant-a' });
			const foreign = await rows('ProductVariant').save({ tenantId: 'tenant-b' });
			const additions = [own.id, foreign.id].map((variantId, ordering) => ({
				id: `action-${ordering}`,
				action: OrderChangeActionType.ITEM_ADD,
				ordering,
				details: { variantId }
			}));
			jest.spyOn(changes, 'findOneByIdString').mockResolvedValue({
				id: 'change-1',
				orderId: 'order-1',
				status: 'PENDING',
				actions: additions
			} as never);

			await expect(changes.confirm('change-1')).rejects.toThrow('A related record belongs to another tenant');

			expect(await stored('OrderLine', 'variantId')).toEqual([]);
		});
	});
});
