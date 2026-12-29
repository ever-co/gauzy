/**
 * The document flow of a purchase order, read from a real database holding two organizations of one tenant.
 *
 * The services are the package's own and the database is an in-memory better-sqlite3 connection. `@gauzy/core` is
 * doubled at the module boundary for the reason the package's other suites give (its barrel boots the whole
 * application), and its CRUD base is reduced to the tenant-scoped reads the real one performs. The core invoice and
 * invoice line are mapped by fixture schemas with the columns the flow reads.
 */
jest.mock('@gauzy/core', () => {
	const { NotFoundException } = require('@nestjs/common');
	const { ApiErrorCode, commitVersionedUpdate } = require('../testing/versioned-write.double');

	/** A no-op decorator factory: the entities are declared, and mapped below by fixture schemas. */
	const decorator = () => () => undefined;

	class BaseEntity {}

	/** The CRUD base, reduced to the tenant-scoped read the real one performs. */
	class TenantAwareCrudService {
		constructor(
			protected readonly typeOrmRepository: any,
			protected readonly mikroOrmRepository?: any
		) {}

		async findOneByIdString(id: any): Promise<any> {
			const record = await this.typeOrmRepository.findOne({ where: { id, tenantId: mockCaller.tenantId } });

			if (!record) {
				throw new NotFoundException('The requested record was not found');
			}

			return record;
		}
	}

	return {
		ApiErrorCode,
		commitVersionedUpdate,
		readAffectedRows: jest.requireActual('@gauzy/core/src/lib/database/database.helper').readAffectedRows,
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		TenantAwareCrudService,
		// Whose rows the plain ids name is decided against real rows, in `purchasing-references.db.spec.ts`.
		assertPlainReferencesNotForeign: async () => undefined,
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
		ColumnNumericTransformerPipe: class {
			to(value: unknown) {
				return value;
			}
			from(value: unknown) {
				return value;
			}
		},
		BaseEvent: class {},
		EventBus: class {},
		Invoice: class Invoice {},
		InvoiceItem: class InvoiceItem {},
		Organization: class Organization {},
		OrganizationVendor: class OrganizationVendor {},
		ProductVariant: class ProductVariant {},
		ProductVariantPrice: class ProductVariantPrice {},
		SequenceService: class SequenceService {},
		TenantSettingService: class TenantSettingService {},
		User: class User {},
		Warehouse: class Warehouse {},
		RequestContext: {
			currentUser: () => (mockCaller.tenantId ? { tenantId: mockCaller.tenantId } : null),
			currentUserId: () => null,
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => mockCaller.organizationId,
			currentEmployeeId: () => null,
			hasPermission: (permission: string) => mockCaller.permissions.includes(permission)
		}
	};
});

jest.mock('@gauzy/config', () => ({
	isMySQL: () => false,
	isPostgres: () => false,
	DatabaseTypeEnum: {
		mongodb: 'mongodb',
		sqlite: 'sqlite',
		betterSqlite3: 'better-sqlite3',
		postgres: 'postgres',
		mysql: 'mysql'
	}
}));

/** The caller the request context answers with. */
const mockCaller: { tenantId: string | null; organizationId: string | null; permissions: string[] } = {
	tenantId: null,
	organizationId: null,
	permissions: []
};

import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { Invoice, InvoiceItem } from '@gauzy/core';
import { GoodsReceiptLine } from '../goods-receipt-line/goods-receipt-line.entity';
import { GoodsReceipt } from '../goods-receipt/goods-receipt.entity';
import { PurchaseOrderLine } from '../purchase-order-line/purchase-order-line.entity';
import { PurchaseOrderLineService } from '../purchase-order-line/purchase-order-line.service';
import { GoodsReceiptStatus, PurchaseOrderStatus } from '../purchasing.types';
import { PurchaseOrder } from './purchase-order.entity';
import { PurchaseOrderFlowService } from './purchase-order-flow.service';
import { PurchaseOrderService } from './purchase-order.service';

type Row = Record<string, any>;

const TENANT = '00000000-0000-4000-8000-00000000000a';
const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER_ORG = '00000000-0000-4000-8000-0000000000a2';
const VENDOR = '00000000-0000-4000-8000-0000000000f1';
const WAREHOUSE = '00000000-0000-4000-8000-0000000001a1';
const ORDER = '00000000-0000-4000-8000-0000000002a1';
const OTHER_ORDER = '00000000-0000-4000-8000-0000000002a2';
const FOREIGN_ORDER = '00000000-0000-4000-8000-0000000002b1';
const LINE_A = '00000000-0000-4000-8000-0000000003a1';
const LINE_B = '00000000-0000-4000-8000-0000000003b1';
const OTHER_LINE = '00000000-0000-4000-8000-0000000003c1';
const VARIANT_A = '00000000-0000-4000-8000-0000000004a1';
const VARIANT_B = '00000000-0000-4000-8000-0000000004b1';
const ANCHORED_RECEIPT = '00000000-0000-4000-8000-0000000005a1';
const CONSOLIDATED_RECEIPT = '00000000-0000-4000-8000-0000000005a2';
const REVERSED_RECEIPT = '00000000-0000-4000-8000-0000000005a3';
const FOREIGN_RECEIPT = '00000000-0000-4000-8000-0000000005b1';
const BILL = '00000000-0000-4000-8000-0000000006a1';
const ESTIMATE = '00000000-0000-4000-8000-0000000006a2';
const FOREIGN_BILL = '00000000-0000-4000-8000-0000000006b1';
const BILL_LINE = '00000000-0000-4000-8000-0000000007a1';

/*
|--------------------------------------------------------------------------
| Fixture schemas: the columns the flow reads
|--------------------------------------------------------------------------
*/

const base = () => ({
	id: { type: 'varchar', primary: true, generated: 'uuid' },
	createdAt: { type: 'datetime', createDate: true },
	updatedAt: { type: 'datetime', updateDate: true },
	deletedAt: { type: 'datetime', nullable: true, deleteDate: true },
	tenantId: { type: 'varchar', nullable: true },
	organizationId: { type: 'varchar', nullable: true }
});

const decimal = (options: Row = {}) => ({ type: 'decimal', precision: 20, scale: 6, default: 0, ...options });
const optional = (type: string) => ({ type, nullable: true });

const schemas = [
	new EntitySchema<any>({
		name: 'PurchaseOrder',
		target: PurchaseOrder,
		tableName: 'purchase_order',
		columns: {
			...(base() as any),
			number: { type: 'varchar' },
			vendorId: { type: 'varchar' },
			warehouseId: { type: 'varchar' },
			status: { type: 'varchar' },
			currency: { type: 'varchar' },
			grandTotal: decimal(),
			orderedAt: optional('datetime'),
			version: { type: 'int', default: 1 }
		}
	}),
	new EntitySchema<any>({
		name: 'PurchaseOrderLine',
		target: PurchaseOrderLine,
		tableName: 'purchase_order_line',
		columns: {
			...(base() as any),
			variantId: { type: 'varchar' },
			quantity: decimal(),
			receivedQuantity: decimal(),
			damagedQuantity: decimal(),
			billedQuantity: decimal(),
			purchaseOrderId: { type: 'varchar' }
		}
	}),
	new EntitySchema<any>({
		name: 'GoodsReceipt',
		target: GoodsReceipt,
		tableName: 'goods_receipt',
		columns: {
			...(base() as any),
			number: { type: 'varchar' },
			status: { type: 'varchar' },
			receivedAt: { type: 'datetime' },
			canceledAt: optional('datetime'),
			purchaseOrderId: optional('varchar'),
			warehouseId: { type: 'varchar' }
		}
	}),
	new EntitySchema<any>({
		name: 'GoodsReceiptLine',
		target: GoodsReceiptLine,
		tableName: 'goods_receipt_line',
		columns: {
			...(base() as any),
			purchaseOrderLineId: { type: 'varchar' },
			variantId: { type: 'varchar' },
			quantity: decimal(),
			damagedQuantity: decimal(),
			receiptId: { type: 'varchar' }
		}
	}),
	new EntitySchema<any>({
		name: 'Invoice',
		target: Invoice,
		tableName: 'invoice',
		columns: {
			...(base() as any),
			invoiceNumber: optional('int'),
			invoiceDate: optional('datetime'),
			currency: optional('varchar'),
			status: optional('varchar'),
			isEstimate: optional('boolean')
		}
	}),
	new EntitySchema<any>({
		name: 'InvoiceItem',
		target: InvoiceItem,
		tableName: 'invoice_item',
		columns: {
			...(base() as any),
			quantity: decimal(),
			invoiceId: optional('varchar'),
			purchaseOrderLineId: optional('varchar')
		}
	})
];

/*
|--------------------------------------------------------------------------
| Harness
|--------------------------------------------------------------------------
*/

interface IHarness {
	dataSource: DataSource;
	flow: PurchaseOrderFlowService;
	set: (table: string, id: string, values: Row) => Promise<void>;
}

async function harness(): Promise<IHarness> {
	const dataSource = new DataSource({
		type: 'better-sqlite3',
		database: ':memory:',
		entities: schemas,
		synchronize: true,
		logging: false
	});
	await dataSource.initialize();

	const insert = async (table: string, row: Row) => {
		const columns = Object.keys(row);
		await dataSource.query(
			`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
			columns.map((column) => row[column])
		);
	};
	const scope = { tenantId: TENANT, organizationId: ORG };
	const foreign = { tenantId: TENANT, organizationId: OTHER_ORG };
	const order = (id: string, number: string, at: Row) => ({
		id,
		number,
		vendorId: VENDOR,
		warehouseId: WAREHOUSE,
		status: PurchaseOrderStatus.PARTIALLY_RECEIVED,
		currency: 'USD',
		grandTotal: '35.00',
		version: 4,
		...at
	});

	// PO-1 orders 10 of A and 5 of B. A has 4 good and 1 damaged in; B has 2 in, through a delivery shared with PO-2.
	await insert('purchase_order', order(ORDER, 'PO-1', scope));
	await insert('purchase_order', order(OTHER_ORDER, 'PO-2', scope));
	await insert('purchase_order', order(FOREIGN_ORDER, 'PO-9', foreign));
	await insert('purchase_order_line', {
		id: LINE_A,
		purchaseOrderId: ORDER,
		variantId: VARIANT_A,
		quantity: '10',
		receivedQuantity: '4',
		damagedQuantity: '1',
		billedQuantity: '4',
		createdAt: '2026-11-01 10:00:00',
		...scope
	});
	await insert('purchase_order_line', {
		id: LINE_B,
		purchaseOrderId: ORDER,
		variantId: VARIANT_B,
		quantity: '5',
		receivedQuantity: '2',
		createdAt: '2026-11-01 10:00:01',
		...scope
	});
	await insert('purchase_order_line', {
		id: OTHER_LINE,
		purchaseOrderId: OTHER_ORDER,
		variantId: VARIANT_A,
		quantity: '3',
		receivedQuantity: '3',
		...scope
	});

	const receipt = (id: string, number: string, at: Row) => ({
		id,
		number,
		status: GoodsReceiptStatus.POSTED,
		warehouseId: WAREHOUSE,
		...at
	});
	const receiptLine = (receiptId: string, purchaseOrderLineId: string, quantity: string, at: Row) => ({
		receiptId,
		purchaseOrderLineId,
		variantId: VARIANT_A,
		quantity,
		...at
	});

	await insert(
		'goods_receipt',
		receipt(ANCHORED_RECEIPT, 'GR-1', { purchaseOrderId: ORDER, receivedAt: '2026-11-02', ...scope })
	);
	await insert('goods_receipt', receipt(CONSOLIDATED_RECEIPT, 'GR-2', { receivedAt: '2026-11-03', ...scope }));
	await insert(
		'goods_receipt',
		receipt(REVERSED_RECEIPT, 'GR-3', {
			purchaseOrderId: ORDER,
			status: GoodsReceiptStatus.CANCELED,
			receivedAt: '2026-11-04',
			canceledAt: '2026-11-05',
			...scope
		})
	);
	// A receipt of the other organization whose line names a line id of PO-1: the flow must not list it.
	await insert('goods_receipt', receipt(FOREIGN_RECEIPT, 'GR-9', { receivedAt: '2026-11-01', ...foreign }));
	await insert('goods_receipt_line', {
		...receiptLine(ANCHORED_RECEIPT, LINE_A, '4', scope),
		id: '00000000-0000-4000-8000-0000000008a1',
		damagedQuantity: '1'
	});
	await insert('goods_receipt_line', {
		...receiptLine(CONSOLIDATED_RECEIPT, LINE_B, '2', scope),
		id: '00000000-0000-4000-8000-0000000008a2'
	});
	await insert('goods_receipt_line', {
		...receiptLine(CONSOLIDATED_RECEIPT, OTHER_LINE, '3', scope),
		id: '00000000-0000-4000-8000-0000000008a3'
	});
	await insert('goods_receipt_line', {
		...receiptLine(REVERSED_RECEIPT, LINE_A, '3', scope),
		id: '00000000-0000-4000-8000-0000000008a4'
	});
	await insert('goods_receipt_line', {
		...receiptLine(FOREIGN_RECEIPT, LINE_A, '7', foreign),
		id: '00000000-0000-4000-8000-0000000008b1'
	});

	// INV 7 bills 4 of line A and a line of its own; an estimate quotes line B; another organization's bill names A.
	await insert('invoice', {
		id: BILL,
		invoiceNumber: 7,
		invoiceDate: '2026-11-06',
		currency: 'USD',
		status: 'SENT',
		isEstimate: 0,
		...scope
	});
	await insert('invoice', { id: ESTIMATE, invoiceNumber: 8, invoiceDate: '2026-11-06', isEstimate: 1, ...scope });
	await insert('invoice', {
		id: FOREIGN_BILL,
		invoiceNumber: 9,
		invoiceDate: '2026-11-06',
		isEstimate: 0,
		...foreign
	});
	await insert('invoice_item', {
		id: BILL_LINE,
		invoiceId: BILL,
		purchaseOrderLineId: LINE_A,
		quantity: '4',
		...scope
	});
	await insert('invoice_item', {
		id: '00000000-0000-4000-8000-0000000007a2',
		invoiceId: BILL,
		quantity: '1',
		...scope
	});
	await insert('invoice_item', {
		id: '00000000-0000-4000-8000-0000000007a3',
		invoiceId: ESTIMATE,
		purchaseOrderLineId: LINE_B,
		quantity: '5',
		...scope
	});
	await insert('invoice_item', {
		id: '00000000-0000-4000-8000-0000000007b1',
		invoiceId: FOREIGN_BILL,
		purchaseOrderLineId: LINE_A,
		quantity: '6',
		...foreign
	});

	const repository = (entity: unknown) => dataSource.getRepository(entity as any) as any;
	const orderLines = new PurchaseOrderLineService(repository(PurchaseOrderLine), undefined as any, undefined as any);
	const orders = new PurchaseOrderService(repository(PurchaseOrder), undefined as any, orderLines, undefined as any);

	return {
		dataSource,
		flow: new PurchaseOrderFlowService(orders, orderLines),
		set: async (table, id, values) => {
			const columns = Object.keys(values);
			await dataSource.query(
				`UPDATE "${table}" SET ${columns.map((column) => `"${column}" = ?`).join(', ')} WHERE "id" = ?`,
				[...columns.map((column) => values[column]), id]
			);
		}
	};
}

describe('PurchaseOrderFlowService — the documents downstream of a purchase order (DB-backed)', () => {
	let h: IHarness;

	beforeEach(async () => {
		h = await harness();
		mockCaller.tenantId = TENANT;
		mockCaller.organizationId = ORG;
		mockCaller.permissions = [PermissionsEnum.INVOICES_VIEW];
	});

	afterEach(async () => {
		mockCaller.tenantId = null;
		mockCaller.organizationId = null;
		mockCaller.permissions = [];
		await h.dataSource.destroy();
	});

	it('answers the order and each line with what arrived, what was billed and what it still waits for', async () => {
		const flow = await h.flow.flow(ORDER);

		expect(flow.purchaseOrder).toEqual(
			expect.objectContaining({
				purchaseOrderId: ORDER,
				number: 'PO-1',
				status: PurchaseOrderStatus.PARTIALLY_RECEIVED,
				version: 4
			})
		);
		expect(flow.lines).toEqual([
			{
				purchaseOrderLineId: LINE_A,
				variantId: VARIANT_A,
				quantity: '10.000000',
				receivedQuantity: '4.000000',
				damagedQuantity: '1.000000',
				billedQuantity: '4.000000',
				openQuantity: '5.000000'
			},
			{
				purchaseOrderLineId: LINE_B,
				variantId: VARIANT_B,
				quantity: '5.000000',
				receivedQuantity: '2.000000',
				damagedQuantity: '0.000000',
				billedQuantity: '0.000000',
				openQuantity: '3.000000'
			}
		]);
	});

	it('lists the anchored, the consolidated and the reversed receipts, each with its lines against this order only', async () => {
		const { receipts } = await h.flow.flow(ORDER);

		expect(receipts.map((receipt) => [receipt.number, receipt.status])).toEqual([
			['GR-1', GoodsReceiptStatus.POSTED],
			['GR-2', GoodsReceiptStatus.POSTED],
			['GR-3', GoodsReceiptStatus.CANCELED]
		]);
		expect(receipts[0].lines).toEqual([
			expect.objectContaining({ purchaseOrderLineId: LINE_A, quantity: '4.000000', damagedQuantity: '1.000000' })
		]);
		// GR-2 also received PO-2's line; this order's flow shows only its own.
		expect(receipts[1].lines).toEqual([
			expect.objectContaining({ purchaseOrderLineId: LINE_B, quantity: '2.000000' })
		]);
	});

	it('never lists a receipt or a bill of another organization, even one naming a line of this order', async () => {
		const flow = await h.flow.flow(ORDER);

		expect(flow.receipts.map((receipt) => receipt.goodsReceiptId)).not.toContain(FOREIGN_RECEIPT);
		expect(flow.bills.map((bill) => bill.invoiceId)).not.toContain(FOREIGN_BILL);
	});

	it('lists the bills naming the order lines with those lines, and leaves estimates out', async () => {
		const { bills, hiddenBillCount } = await h.flow.flow(ORDER);

		expect(bills).toEqual([
			expect.objectContaining({
				invoiceId: BILL,
				invoiceNumber: 7,
				status: 'SENT',
				currency: 'USD',
				lines: [{ invoiceItemId: BILL_LINE, purchaseOrderLineId: LINE_A, quantity: '4.000000' }]
			})
		]);
		expect(hiddenBillCount).toBe(0);
	});

	it('counts the bills, and describes none, for a caller who may not read invoices', async () => {
		mockCaller.permissions = [];

		const { bills, hiddenBillCount, receipts } = await h.flow.flow(ORDER);

		expect(bills).toEqual([]);
		expect(hiddenBillCount).toBe(1);
		expect(receipts).toHaveLength(3);
	});

	it('answers no open quantity once the order is closed, because the rest is abandoned', async () => {
		await h.set('purchase_order', ORDER, { status: PurchaseOrderStatus.CLOSED });

		const { lines } = await h.flow.flow(ORDER);

		expect(lines.map((line) => line.openQuantity)).toEqual(['0.000000', '0.000000']);
	});

	it('answers an order with no lines with an empty flow', async () => {
		await h.dataSource.query(`DELETE FROM "purchase_order_line" WHERE "purchaseOrderId" = ?`, [ORDER]);

		const flow = await h.flow.flow(ORDER);

		expect(flow.lines).toEqual([]);
		expect(flow.receipts).toEqual([]);
		expect(flow.bills).toEqual([]);
	});

	it('answers an order of another organization as one that does not exist', async () => {
		await expect(h.flow.flow(FOREIGN_ORDER)).rejects.toBeInstanceOf(NotFoundException);
	});
});
