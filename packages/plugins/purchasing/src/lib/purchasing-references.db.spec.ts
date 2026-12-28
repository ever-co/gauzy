/**
 * The rows an order, its lines and its receipt lines point at, against a real database holding two tenants.
 *
 * None of these ids is a relation, so no check of the platform saw them: a caller could store the payment term, the
 * variant, the unit, the supplier term or the bin of another tenant on a document of its own.
 *
 * The services, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give, with its CRUD base reduced to the reads and writes these calls make.
 */
jest.mock('@gauzy/core', () => {
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const { ApiErrorCode, commitVersionedUpdate } = require('./testing/versioned-write.double');
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		get ormType(): string {
			return 'typeorm';
		}

		async assertNestedGraphNotForeign(): Promise<void> {}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(criteria: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(criteria, partial);
		}
	}

	return {
		ApiErrorCode,
		assertPlainReferencesNotForeign,
		commitVersionedUpdate,
		readAffectedRows: jest.requireActual('@gauzy/core/src/lib/database/database.helper').readAffectedRows,
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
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
		Organization: class Organization {},
		OrganizationVendor: class OrganizationVendor {},
		ProductVariant: class ProductVariant {},
		ProductVariantPrice: class ProductVariantPrice {},
		SequenceService: class SequenceService {},
		TenantSettingService: class TenantSettingService {},
		User: class User {},
		Warehouse: class Warehouse {},
		RequestContext: {
			currentUserId: () => null,
			currentTenantId: () => 'tenant-a',
			currentOrganizationId: () => 'organization-a'
		}
	};
});
jest.mock('@gauzy/config', () => ({
	isMySQL: () => false,
	isPostgres: () => false,
	DatabaseTypeEnum: { sqlite: 'sqlite', betterSqlite3: 'better-sqlite3', postgres: 'postgres', mysql: 'mysql' }
}));

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { OrganizationVendor, Warehouse } from '@gauzy/core';
import { GoodsReceipt } from './goods-receipt/goods-receipt.entity';
import { GoodsReceiptLine } from './goods-receipt-line/goods-receipt-line.entity';
import { GoodsReceiptLineService } from './goods-receipt-line/goods-receipt-line.service';
import { PurchaseOrderLine } from './purchase-order-line/purchase-order-line.entity';
import { PurchaseOrderLineService } from './purchase-order-line/purchase-order-line.service';
import { PurchaseOrder } from './purchase-order/purchase-order.entity';
import { PurchaseOrderService } from './purchase-order/purchase-order.service';
import { PurchaseOrderStatus } from './purchasing.types';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const amount: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const scope = { tenantId: text, organizationId: text };
const base = { id, ...scope, createdAt: { type: 'datetime', createDate: true } as EntitySchemaColumnOptions };
const removable = {
	...base,
	deletedAt: { type: 'datetime', nullable: true, deleteDate: true } as EntitySchemaColumnOptions
};
const totals = {
	subtotal: amount,
	discountTotal: amount,
	taxTotal: amount,
	shippingTotal: amount,
	grandTotal: amount
};
const figures = {
	quantity: amount,
	receivedQuantity: amount,
	damagedQuantity: amount,
	billedQuantity: amount,
	conversionFactor: amount,
	unitCost: amount,
	discountTotal: amount,
	total: amount
};

const target = (name: string, tableName: string) =>
	new EntitySchema<any>({ name, tableName, columns: { id, ...scope } });

const schemas = [
	target('PaymentTerm', 'payment_term'),
	target('ProductVariant', 'product_variant'),
	target('Unit', 'unit'),
	target('VendorProductTerm', 'vendor_product_term'),
	target('WarehouseBin', 'warehouse_bin'),
	new EntitySchema<any>({ name: 'Warehouse', target: Warehouse, tableName: 'warehouse', columns: base }),
	new EntitySchema<any>({
		name: 'OrganizationVendor',
		target: OrganizationVendor,
		tableName: 'organization_vendor',
		columns: {
			...base,
			isActive: { type: 'boolean', default: true },
			isArchived: { type: 'boolean', default: false }
		}
	}),
	new EntitySchema<any>({
		name: 'PurchaseOrder',
		target: PurchaseOrder,
		tableName: 'purchase_order',
		columns: {
			...removable,
			...totals,
			number: text,
			vendorId: text,
			warehouseId: text,
			buyerUserId: text,
			status: text,
			currency: text,
			paymentTermId: text,
			dueDate: { type: 'datetime', nullable: true },
			expectedAt: { type: 'datetime', nullable: true },
			approvedAt: { type: 'datetime', nullable: true },
			approvedByUserId: text,
			approvalId: text,
			version: { type: 'int', default: 1 }
		},
		relations: {
			lines: { type: 'one-to-many', target: 'PurchaseOrderLine', inverseSide: 'purchaseOrder' },
			receipts: { type: 'one-to-many', target: 'GoodsReceipt', inverseSide: 'purchaseOrder' },
			vendor: { type: 'many-to-one', target: 'OrganizationVendor', joinColumn: { name: 'vendorId' } },
			warehouse: { type: 'many-to-one', target: 'Warehouse', joinColumn: { name: 'warehouseId' } }
		}
	}),
	new EntitySchema<any>({
		name: 'PurchaseOrderLine',
		target: PurchaseOrderLine,
		tableName: 'purchase_order_line',
		columns: {
			...removable,
			...figures,
			purchaseOrderId: text,
			variantId: text,
			unitId: text,
			vendorTermId: text,
			metadata: { type: 'simple-json', nullable: true }
		},
		relations: {
			purchaseOrder: { type: 'many-to-one', target: 'PurchaseOrder', joinColumn: { name: 'purchaseOrderId' } }
		}
	}),
	new EntitySchema<any>({
		name: 'GoodsReceipt',
		target: GoodsReceipt,
		tableName: 'goods_receipt',
		columns: { ...removable, purchaseOrderId: text },
		relations: {
			purchaseOrder: { type: 'many-to-one', target: 'PurchaseOrder', joinColumn: { name: 'purchaseOrderId' } }
		}
	}),
	new EntitySchema<any>({
		name: 'GoodsReceiptLine',
		target: GoodsReceiptLine,
		tableName: 'goods_receipt_line',
		columns: {
			...removable,
			receiptId: text,
			purchaseOrderLineId: text,
			variantId: text,
			quantity: amount,
			warehouseBinId: text
		}
	})
];

describe('The purchasing writes point only at rows the tenant may use', () => {
	let dataSource: DataSource;
	let orders: PurchaseOrderService;
	let orderLines: PurchaseOrderLineService;
	let receiptLines: GoodsReceiptLineService;
	let draft: any;
	let draftLine: any;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;
	const own = { tenantId: 'tenant-a', organizationId: 'organization-a' };
	const priced = { quantity: '1', unitCost: '1' };

	/** An order of the draft's supplier and location, with one line. */
	const raise = (order: object, line: object = {}) =>
		orders.create({
			vendorId: draft.vendorId,
			warehouseId: draft.warehouseId,
			currency: 'USD',
			lines: [{ variantId: draftLine.variantId, ...priced, ...line }],
			...order
		} as any);
	const receive = (warehouseBinId: string | null, manager?: any) =>
		receiptLines.writeLines(
			'receipt-1',
			[
				{
					purchaseOrderLineId: draftLine.id,
					variantId: draftLine.variantId,
					quantity: '1',
					warehouseBinId
				} as any
			],
			own,
			manager
		);

	/** Every write that takes one of the ids, with the table that stores it. */
	const writes: Array<{
		name: string;
		member: string;
		target: string;
		table: string;
		write: (id: string | null) => Promise<any>;
	}> = [
		{
			name: 'a new order',
			member: 'paymentTermId',
			target: 'PaymentTerm',
			table: 'PurchaseOrder',
			write: (paymentTermId) => raise({ paymentTermId })
		},
		{
			name: 'an amended order',
			member: 'paymentTermId',
			target: 'PaymentTerm',
			table: 'PurchaseOrder',
			write: (paymentTermId) => orders.update(draft.id, { paymentTermId } as any)
		},
		...['unitId', 'vendorTermId'].flatMap((member) => {
			const line = {
				member,
				target: member === 'unitId' ? 'Unit' : 'VendorProductTerm',
				table: 'PurchaseOrderLine'
			};

			return [
				{
					...line,
					name: 'a line of a new order',
					write: (rowId: string | null) => raise({}, { [member]: rowId })
				},
				{
					...line,
					name: 'a line of an amended order',
					write: (rowId: string | null) =>
						orders.update(draft.id, {
							lines: [{ variantId: draftLine.variantId, ...priced, [member]: rowId }]
						} as any)
				},
				{
					...line,
					name: 'an added line',
					write: (rowId: string | null) =>
						orderLines.addLine(draft.id, {
							variantId: draftLine.variantId,
							expectedAt: new Date(0),
							...priced,
							[member]: rowId
						} as any)
				},
				{
					...line,
					name: 'an edited line',
					write: (rowId: string | null) => orderLines.update(draftLine.id, { [member]: rowId } as any)
				}
			];
		}),
		{
			name: 'a receipt line written in the transaction of its receipt',
			member: 'warehouseBinId',
			target: 'WarehouseBin',
			table: 'GoodsReceiptLine',
			write: (binId) => receive(binId, dataSource.manager)
		},
		{
			name: 'a receipt line written on its own',
			member: 'warehouseBinId',
			target: 'WarehouseBin',
			table: 'GoodsReceiptLine',
			write: (binId) => receive(binId)
		}
	];

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();

		const pricing: any = {
			priceLine: async ({ unitCost }: any) => ({
				unitCost,
				discountTotal: '0',
				leadTimeDays: 0,
				source: 'MANUAL',
				warnings: []
			})
		};
		const sequence: any = { allocate: async () => ({ formatted: 'PO-2' }) };
		orderLines = new PurchaseOrderLineService(rows('PurchaseOrderLine'), undefined as any, pricing);
		orders = new PurchaseOrderService(rows('PurchaseOrder'), undefined as any, orderLines, sequence);
		receiptLines = new GoodsReceiptLineService(rows('GoodsReceiptLine'), undefined as any);

		const vendor = await rows('OrganizationVendor').save({ ...own });
		const warehouse = await rows('Warehouse').save({ ...own });
		const variant = await rows('ProductVariant').save({ ...own });
		draft = await rows('PurchaseOrder').save({
			...own,
			number: 'PO-1',
			vendorId: vendor.id,
			warehouseId: warehouse.id,
			status: PurchaseOrderStatus.DRAFT,
			currency: 'USD'
		});
		draftLine = await rows('PurchaseOrderLine').save({
			...own,
			...priced,
			purchaseOrderId: draft.id,
			variantId: variant.id
		});
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	/** How many rows stand in each table a purchasing write touches. */
	const standing = () =>
		Promise.all(['PurchaseOrder', 'PurchaseOrderLine', 'GoodsReceiptLine'].map((name) => rows(name).count()));

	it.each(writes)('refuses $member of another tenant on $name, and writes nothing', async (current) => {
		const foreign = await rows(current.target).save({ tenantId: 'tenant-b' });
		const before = await standing();

		await expect(current.write(foreign.id)).rejects.toBeInstanceOf(ForbiddenException);

		expect(await rows(current.table).countBy({ [current.member]: foreign.id })).toBe(0);
		expect(await standing()).toEqual(before);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores $member of a row of $tenantId on $name', async (current) => {
		const row = await rows(current.target).save({ tenantId: current.tenantId });

		await current.write(row.id);

		expect(await rows(current.table).countBy({ [current.member]: row.id })).toBe(1);
	});

	it.each(writes)('writes $name with no $member', async (current) => {
		await expect(current.write(null)).resolves.toBeDefined();
	});

	it.each([
		{ name: 'a new order', write: (variantId: string) => raise({}, { variantId }) },
		{
			name: 'an amended order',
			write: (variantId: string) => orders.update(draft.id, { lines: [{ variantId, ...priced }] } as any)
		},
		{
			name: 'an added line',
			write: (variantId: string) => orderLines.addLine(draft.id, { variantId, ...priced } as any)
		},
		{ name: 'an edited line', write: (variantId: string) => orderLines.update(draftLine.id, { variantId } as any) }
	])('refuses to order a variant of another tenant on $name', async ({ write }) => {
		const foreign = await rows('ProductVariant').save({ tenantId: 'tenant-b' });
		const before = await standing();

		await expect(write(foreign.id)).rejects.toBeInstanceOf(ForbiddenException);

		expect(await standing()).toEqual(before);
		expect(await rows('PurchaseOrderLine').countBy({ variantId: draftLine.variantId })).toBe(1);
	});
});
