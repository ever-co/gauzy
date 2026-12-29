/**
 * The purchasing facts each lifecycle step appends to the platform outbox, against a real database.
 *
 * The services are the package's own and the database is an in-memory better-sqlite3 connection. The outbox is a
 * double that writes its row through the manager it is handed, exactly as the platform's `append` does, so a row
 * appended inside a receiving transaction commits or rolls back with that transaction. `@gauzy/core` is doubled at the
 * module boundary for the reason the package's other suites give, and its CRUD base is reduced to the tenant-scoped
 * reads and writes the real one performs.
 */
jest.mock('@gauzy/core', () => {
	const { NotFoundException } = require('@nestjs/common');
	const { ApiErrorCode, commitVersionedUpdate } = require('../testing/versioned-write.double');

	/** A no-op decorator factory: the entities are declared, and mapped below by fixture schemas. */
	const decorator = () => () => undefined;

	class BaseEntity {}

	/** The CRUD base, reduced to what the real one does for these calls: everything scoped to the caller's tenant. */
	class TenantAwareCrudService {
		constructor(
			protected readonly typeOrmRepository: any,
			protected readonly mikroOrmRepository?: any
		) {}

		private scoped(where: Record<string, unknown> = {}): Record<string, unknown> {
			return { ...where, ...(mockCaller.tenantId ? { tenantId: mockCaller.tenantId } : {}) };
		}

		async assertNestedGraphNotForeign(): Promise<void> {
			return undefined;
		}

		async findOneByIdString(id: any, options: any = {}): Promise<any> {
			const record = await this.typeOrmRepository.findOne({
				...options,
				where: this.scoped({ ...(options.where ?? {}), id })
			});

			if (!record) {
				throw new NotFoundException('The requested record was not found');
			}

			return record;
		}

		async update(criteria: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(
				this.scoped(typeof criteria === 'string' ? { id: criteria } : criteria),
				partial
			);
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
		EventOutboxService: class EventOutboxService {},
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
			hasPermission: () => false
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
const mockCaller: { tenantId: string | null; organizationId: string | null } = { tenantId: null, organizationId: null };

import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { DataSource, EntityManager, EntitySchema } from 'typeorm';
import { IOutboxWriteInput } from '@gauzy/contracts';
import { Warehouse } from '@gauzy/core';
import { GoodsReceiptLine } from '../goods-receipt-line/goods-receipt-line.entity';
import { GoodsReceiptLineService } from '../goods-receipt-line/goods-receipt-line.service';
import { GoodsReceipt } from '../goods-receipt/goods-receipt.entity';
import { GoodsReceiptService } from '../goods-receipt/goods-receipt.service';
import { PurchaseOrderLine } from '../purchase-order-line/purchase-order-line.entity';
import { PurchaseOrderLineService } from '../purchase-order-line/purchase-order-line.service';
import { PurchaseOrder } from '../purchase-order/purchase-order.entity';
import { PurchaseOrderService } from '../purchase-order/purchase-order.service';
import { PurchaseOrderStatus } from '../purchasing.types';
import { PurchasingEvents } from './purchasing.events';

type Row = Record<string, any>;

const TENANT = '00000000-0000-4000-8000-00000000000a';
const ORG = '00000000-0000-4000-8000-0000000000a1';
const VENDOR = '00000000-0000-4000-8000-0000000000f1';
const WAREHOUSE = '00000000-0000-4000-8000-0000000001a1';
const ORDER = '00000000-0000-4000-8000-0000000002a1';
const LINE_A = '00000000-0000-4000-8000-0000000003a1';
const LINE_B = '00000000-0000-4000-8000-0000000003b1';
const VARIANT_A = '00000000-0000-4000-8000-0000000004a1';
const VARIANT_B = '00000000-0000-4000-8000-0000000004b1';

/*
|--------------------------------------------------------------------------
| Fixture schemas: the columns the services read and write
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
		name: 'Warehouse',
		target: Warehouse,
		tableName: 'warehouse',
		columns: { ...(base() as any), name: optional('varchar') }
	}),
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
			subtotal: decimal(),
			discountTotal: decimal(),
			taxTotal: decimal(),
			shippingTotal: decimal(),
			grandTotal: decimal(),
			expectedAt: optional('datetime'),
			orderedAt: optional('datetime'),
			sentAt: optional('datetime'),
			acknowledgedAt: optional('datetime'),
			receivedAt: optional('datetime'),
			approvedAt: optional('datetime'),
			version: { type: 'int', default: 1 },
			note: optional('varchar'),
			metadata: optional('simple-json')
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
			conversionFactor: decimal({ default: 1 }),
			receivedQuantity: decimal(),
			damagedQuantity: decimal(),
			billedQuantity: decimal(),
			unitCost: decimal(),
			vendorTermId: optional('varchar'),
			discountTotal: decimal(),
			total: decimal(),
			expectedAt: optional('datetime'),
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
			receivedByUserId: optional('varchar'),
			canceledAt: optional('datetime'),
			version: { type: 'int', default: 1 },
			note: optional('varchar'),
			metadata: optional('simple-json'),
			purchaseOrderId: optional('varchar'),
			warehouseId: { type: 'varchar' }
		},
		relations: {
			lines: { type: 'one-to-many', target: 'GoodsReceiptLine', inverseSide: 'receipt' },
			warehouse: { type: 'many-to-one', target: 'Warehouse', joinColumn: { name: 'warehouseId' } }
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
			unitCost: decimal(),
			batchNumber: optional('varchar'),
			expiresAt: optional('datetime'),
			warehouseBinId: optional('varchar'),
			stockMovementId: optional('varchar'),
			note: optional('varchar'),
			receiptId: { type: 'varchar' }
		},
		relations: {
			receipt: {
				type: 'many-to-one',
				target: 'GoodsReceipt',
				joinColumn: { name: 'receiptId' },
				onDelete: 'CASCADE'
			}
		}
	})
];

/*
|--------------------------------------------------------------------------
| Harness
|--------------------------------------------------------------------------
*/

/** The platform outbox, doubled: the row is written through the manager handed over, so it joins that transaction. */
interface IOutboxDouble {
	failing: boolean;
	append: jest.Mock<Promise<void>, [EntityManager, IOutboxWriteInput]>;
}

interface IHarness {
	dataSource: DataSource;
	outbox: IOutboxDouble;
	orders: PurchaseOrderService;
	receipts: GoodsReceiptService;
	/** The outbox rows that were committed, oldest first, with their payload parsed. */
	events: () => Promise<Row[]>;
	rows: (table: string) => Promise<Row[]>;
	row: (table: string, id: string) => Promise<Row | undefined>;
	set: (table: string, id: string, values: Row) => Promise<void>;
}

async function harness(options: { withOutbox?: boolean } = {}): Promise<IHarness> {
	const dataSource = new DataSource({
		type: 'better-sqlite3',
		database: ':memory:',
		entities: schemas,
		synchronize: true,
		logging: false
	});
	await dataSource.initialize();
	await dataSource.query(
		`CREATE TABLE "event_outbox" ("id" varchar PRIMARY KEY NOT NULL, "seq" integer NOT NULL, "eventName" varchar NOT NULL, ` +
			`"aggregateType" varchar NOT NULL, "aggregateId" varchar NOT NULL, "payload" text NOT NULL, "tenantId" varchar, "organizationId" varchar)`
	);

	const insert = async (table: string, row: Row) => {
		const columns = Object.keys(row);
		await dataSource.query(
			`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
			columns.map((column) => row[column])
		);
	};
	const scope = { tenantId: TENANT, organizationId: ORG };
	let appended = 0;

	const outbox: IOutboxDouble = {
		failing: false,
		append: jest.fn(async (manager: EntityManager, input: IOutboxWriteInput) => {
			if (outbox.failing) {
				throw new Error('the outbox refused the row');
			}

			appended += 1;
			await manager.query(
				`INSERT INTO "event_outbox" ("id", "seq", "eventName", "aggregateType", "aggregateId", "payload", "tenantId", "organizationId") ` +
					`VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				[
					randomUUID(),
					appended,
					input.name,
					input.aggregateType,
					input.aggregateId,
					JSON.stringify(input.data),
					input.tenantId ?? null,
					input.organizationId ?? null
				]
			);
		})
	};

	await insert('warehouse', { id: WAREHOUSE, ...scope });
	// One sent order: line A is 10 of variant A, line B is 5 of variant B, nothing received yet.
	await insert('purchase_order', {
		id: ORDER,
		number: 'PO-1',
		vendorId: VENDOR,
		warehouseId: WAREHOUSE,
		status: PurchaseOrderStatus.SENT,
		currency: 'USD',
		subtotal: '35.00',
		grandTotal: '35.00',
		version: 3,
		...scope
	});
	await insert('purchase_order_line', {
		id: LINE_A,
		purchaseOrderId: ORDER,
		variantId: VARIANT_A,
		quantity: '10',
		unitCost: '2.00',
		total: '20.00',
		createdAt: '2026-11-01 10:00:00',
		...scope
	});
	await insert('purchase_order_line', {
		id: LINE_B,
		purchaseOrderId: ORDER,
		variantId: VARIANT_B,
		quantity: '5',
		unitCost: '3.00',
		total: '15.00',
		createdAt: '2026-11-01 10:00:01',
		...scope
	});

	const withOutbox = options.withOutbox !== false;
	const repository = (entity: unknown) => dataSource.getRepository(entity as any) as any;
	let receiptNumber = 0;
	const sequence = { allocate: async () => ({ formatted: `GR-${++receiptNumber}` }) };
	const inventory = {
		recordMovement: async () => ({ movementId: randomUUID(), quantityAfter: '0' }),
		putAway: async () => ({ transferOutMovementId: randomUUID(), transferInMovementId: randomUUID() }),
		readPositionBalance: async () => '100'
	};
	const orderLines = new PurchaseOrderLineService(repository(PurchaseOrderLine), undefined as any, undefined as any);
	const orders = new PurchaseOrderService(
		repository(PurchaseOrder),
		undefined as any,
		orderLines,
		sequence as any,
		undefined,
		withOutbox ? (outbox as any) : undefined
	);
	const receiptLines = new GoodsReceiptLineService(repository(GoodsReceiptLine), undefined as any);
	const receipts = new GoodsReceiptService(
		repository(GoodsReceipt),
		undefined as any,
		receiptLines,
		orders,
		orderLines,
		{ overReceiptTolerancePercentOf: async () => undefined } as any,
		{ getResolvedSettings: async () => ({}) } as any,
		sequence as any,
		inventory as any,
		withOutbox ? (outbox as any) : undefined
	);

	const rows = async (table: string) => dataSource.query(`SELECT * FROM "${table}"`);

	return {
		dataSource,
		outbox,
		orders,
		receipts,
		events: async () =>
			(await dataSource.query(`SELECT * FROM "event_outbox" ORDER BY "seq"`)).map((row: Row) => ({
				...row,
				payload: JSON.parse(row.payload)
			})),
		rows,
		row: async (table, id) => (await dataSource.query(`SELECT * FROM "${table}" WHERE "id" = ?`, [id]))[0],
		set: async (table, id, values) => {
			const columns = Object.keys(values);
			await dataSource.query(
				`UPDATE "${table}" SET ${columns.map((column) => `"${column}" = ?`).join(', ')} WHERE "id" = ?`,
				[...columns.map((column) => values[column]), id]
			);
		}
	};
}

/**
 * 4 good and 1 damaged of line A. The facts of a consolidated delivery, across orders, are pinned by
 * `purchasing.events.spec.ts`.
 */
const delivery = () => ({
	purchaseOrderId: ORDER,
	lines: [{ purchaseOrderLineId: LINE_A, quantity: '4', damagedQuantity: '1' }]
});

/** Line A as in `delivery`, and all 5 of line B. */
const twoLineDelivery = () => ({
	purchaseOrderId: ORDER,
	lines: [
		{ purchaseOrderLineId: LINE_A, quantity: '4', damagedQuantity: '1' },
		{ purchaseOrderLineId: LINE_B, quantity: '5' }
	]
});

describe('the purchasing facts each lifecycle step appends to the outbox (DB-backed)', () => {
	let h: IHarness;

	beforeEach(() => {
		mockCaller.tenantId = TENANT;
		mockCaller.organizationId = ORG;
	});

	afterEach(async () => {
		mockCaller.tenantId = null;
		mockCaller.organizationId = null;
		await h.dataSource.destroy();
	});

	describe('a supplier confirming an order', () => {
		beforeEach(async () => {
			h = await harness();
		});

		it('appends purchasing.purchase_order.confirmed with every line and what it still waits for', async () => {
			const acknowledged = await h.orders.acknowledge(ORDER, {
				expectedAt: new Date('2026-12-04T00:00:00.000Z')
			});
			const [event, ...others] = await h.events();

			expect(others).toEqual([]);
			expect(event).toEqual(
				expect.objectContaining({
					eventName: PurchasingEvents.PURCHASE_ORDER_CONFIRMED,
					aggregateType: 'PURCHASE_ORDER',
					aggregateId: ORDER,
					tenantId: TENANT,
					organizationId: ORG
				})
			);
			expect(event.payload).toEqual(
				expect.objectContaining({
					purchaseOrderId: ORDER,
					status: PurchaseOrderStatus.ACKNOWLEDGED,
					expectedAt: '2026-12-04T00:00:00.000Z',
					version: acknowledged.version
				})
			);
			expect(event.payload.lines).toEqual([
				expect.objectContaining({
					purchaseOrderLineId: LINE_A,
					warehouseId: WAREHOUSE,
					incomingQuantity: '10.000000',
					incomingChange: '0.000000'
				}),
				expect.objectContaining({
					purchaseOrderLineId: LINE_B,
					incomingQuantity: '5.000000',
					incomingChange: '0.000000'
				})
			]);
		});

		it('answers with the acknowledged order exactly as without an outbox', async () => {
			const withEvents = await h.orders.acknowledge(ORDER);
			const plain = await harness({ withOutbox: false });

			try {
				const without = await plain.orders.acknowledge(ORDER);

				expect(withEvents.status).toBe(without.status);
				expect(withEvents.version).toBe(without.version);
				expect(Object.keys(withEvents).sort()).toEqual(Object.keys(without).sort());
			} finally {
				await plain.dataSource.destroy();
			}
		});

		it('appends nothing for a confirmation the order refused', async () => {
			await h.set('purchase_order', ORDER, { status: PurchaseOrderStatus.DRAFT });

			await expect(h.orders.acknowledge(ORDER)).rejects.toBeInstanceOf(ConflictException);
			expect(await h.events()).toEqual([]);
		});

		it('hands a failing append to the caller rather than dropping the fact', async () => {
			h.outbox.failing = true;

			await expect(h.orders.acknowledge(ORDER)).rejects.toThrow('the outbox refused the row');
		});

		it('leaves the order sent when the append fails, so the same confirmation goes through again', async () => {
			h.outbox.failing = true;

			await expect(h.orders.acknowledge(ORDER)).rejects.toThrow('the outbox refused the row');
			expect(await h.row('purchase_order', ORDER)).toEqual(
				expect.objectContaining({ status: PurchaseOrderStatus.SENT, version: 3, acknowledgedAt: null })
			);
			expect(await h.events()).toEqual([]);

			h.outbox.failing = false;

			await expect(h.orders.acknowledge(ORDER)).resolves.toMatchObject({
				status: PurchaseOrderStatus.ACKNOWLEDGED,
				version: 4
			});
			expect((await h.events()).map((event) => event.eventName)).toEqual([
				PurchasingEvents.PURCHASE_ORDER_CONFIRMED
			]);
		});

		it('states the confirmed order when a delivery is posted right after the confirmation commits', async () => {
			const readOrder = h.orders.findOneScoped.bind(h.orders);
			let delivered = false;

			// The delivery lands between the confirmation's commit and the first read of the order after it.
			jest.spyOn(h.orders, 'findOneScoped').mockImplementation(async (id) => {
				const stored = await h.row('purchase_order', ORDER);

				if (!delivered && stored?.status === PurchaseOrderStatus.ACKNOWLEDGED) {
					delivered = true;
					await h.receipts.receive(delivery());
				}

				return readOrder(id);
			});

			await h.orders.acknowledge(ORDER);

			const events = await h.events();
			const confirmed = events.find((event) => event.eventName === PurchasingEvents.PURCHASE_ORDER_CONFIRMED);

			expect(confirmed?.payload).toEqual(
				expect.objectContaining({ status: PurchaseOrderStatus.ACKNOWLEDGED, version: 4 })
			);
			expect(confirmed?.payload.lines).toEqual([
				expect.objectContaining({ purchaseOrderLineId: LINE_A, incomingQuantity: '10.000000' }),
				expect.objectContaining({ purchaseOrderLineId: LINE_B, incomingQuantity: '5.000000' })
			]);
			expect(events.map((event) => event.eventName)).toEqual([
				PurchasingEvents.PURCHASE_ORDER_CONFIRMED,
				PurchasingEvents.GOODS_RECEIPT_POSTED
			]);
		});
	});

	describe('goods arriving', () => {
		beforeEach(async () => {
			h = await harness();
		});

		it('appends purchasing.goods_receipt.posted with what each order line still waits for', async () => {
			const posting = await h.receipts.receive(delivery());
			const [event, ...others] = await h.events();

			expect(others).toEqual([]);
			expect(event).toEqual(
				expect.objectContaining({
					eventName: PurchasingEvents.GOODS_RECEIPT_POSTED,
					aggregateType: 'GOODS_RECEIPT',
					aggregateId: posting.id,
					tenantId: TENANT,
					organizationId: ORG
				})
			);
			expect(event.payload).toEqual(
				expect.objectContaining({
					goodsReceiptId: posting.id,
					number: posting.number,
					purchaseOrderId: ORDER,
					warehouseId: WAREHOUSE,
					status: 'POSTED'
				})
			);
			expect(event.payload.lines).toEqual([
				expect.objectContaining({
					purchaseOrderLineId: LINE_A,
					quantity: '4.000000',
					damagedQuantity: '1.000000',
					stockMovementId: expect.any(String)
				})
			]);
			expect(event.payload.purchaseOrders).toEqual([
				expect.objectContaining({ purchaseOrderId: ORDER, status: PurchaseOrderStatus.PARTIALLY_RECEIVED })
			]);
			// Line B received nothing, so the fact does not list it: its incoming figure did not move.
			expect(event.payload.incoming).toEqual([
				expect.objectContaining({
					purchaseOrderLineId: LINE_A,
					variantId: VARIANT_A,
					warehouseId: WAREHOUSE,
					incomingQuantity: '5.000000',
					incomingChange: '-5.000000'
				})
			]);
		});

		it('receives every line of a delivery that names two lines of the order', async () => {
			const posting = await h.receipts.receive(twoLineDelivery());
			const lineA = await h.row('purchase_order_line', LINE_A);
			const lineB = await h.row('purchase_order_line', LINE_B);

			expect(posting.purchaseOrderStatus).toBe(PurchaseOrderStatus.PARTIALLY_RECEIVED);
			expect(Number(posting.outstandingQuantity)).toBe(5);
			expect(Number(lineA?.receivedQuantity)).toBe(4);
			expect(Number(lineA?.damagedQuantity)).toBe(1);
			expect(Number(lineB?.receivedQuantity)).toBe(5);
			expect(Number(lineB?.damagedQuantity)).toBe(0);
			expect(await h.rows('goods_receipt_line')).toHaveLength(2);
		});

		it('appends one posted fact naming both lines of a two-line delivery and what each still waits for', async () => {
			await h.receipts.receive(twoLineDelivery());

			const [event, ...others] = await h.events();

			expect(others).toEqual([]);
			expect(event.payload.lines).toEqual([
				expect.objectContaining({
					purchaseOrderLineId: LINE_A,
					quantity: '4.000000',
					damagedQuantity: '1.000000'
				}),
				expect.objectContaining({ purchaseOrderLineId: LINE_B, quantity: '5.000000' })
			]);
			expect(event.payload.incoming).toEqual([
				expect.objectContaining({
					purchaseOrderLineId: LINE_A,
					incomingQuantity: '5.000000',
					incomingChange: '-5.000000'
				}),
				expect.objectContaining({
					purchaseOrderLineId: LINE_B,
					incomingQuantity: '0.000000',
					incomingChange: '-5.000000'
				})
			]);
		});

		it('answers the posting exactly as without an outbox', async () => {
			const withEvents = await h.receipts.receive(delivery());
			const plain = await harness({ withOutbox: false });

			try {
				const without = await plain.receipts.receive(delivery());

				expect(Object.keys(withEvents).sort()).toEqual(Object.keys(without).sort());
				expect(withEvents.purchaseOrderStatus).toBe(without.purchaseOrderStatus);
				expect(withEvents.receivedQuantity).toBe(without.receivedQuantity);
				expect(withEvents.damagedQuantity).toBe(without.damagedQuantity);
				expect(withEvents.outstandingQuantity).toBe(without.outstandingQuantity);
				expect(withEvents.movementIds).toHaveLength(without.movementIds.length);
			} finally {
				await plain.dataSource.destroy();
			}
		});

		it('leaves no receipt, no line and no moved counter behind when the append fails', async () => {
			h.outbox.failing = true;

			await expect(h.receipts.receive(delivery())).rejects.toThrow('the outbox refused the row');
			expect(await h.rows('goods_receipt')).toEqual([]);
			expect(await h.rows('goods_receipt_line')).toEqual([]);
			expect(Number((await h.row('purchase_order_line', LINE_A))?.receivedQuantity)).toBe(0);
			expect((await h.row('purchase_order', ORDER))?.status).toBe(PurchaseOrderStatus.SENT);
			expect(await h.events()).toEqual([]);
		});

		it('appends nothing for a delivery the order refused', async () => {
			await h.set('purchase_order', ORDER, { status: PurchaseOrderStatus.DRAFT });

			await expect(h.receipts.receive(delivery())).rejects.toBeInstanceOf(ConflictException);
			expect(await h.events()).toEqual([]);
		});

		it('announces a further line posted against a receipt with that line alone', async () => {
			const first = await h.receipts.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: LINE_A, quantity: '4' }]
			});

			await h.receipts.recordLine(first.id, { purchaseOrderLineId: LINE_A, quantity: '3' });

			const events = await h.events();

			expect(events.map((event) => [event.eventName, event.aggregateId])).toEqual([
				[PurchasingEvents.GOODS_RECEIPT_POSTED, first.id],
				[PurchasingEvents.GOODS_RECEIPT_POSTED, first.id]
			]);
			expect(events[1].payload.lines).toEqual([
				expect.objectContaining({ purchaseOrderLineId: LINE_A, quantity: '3.000000' })
			]);
			expect(events[1].payload.incoming).toEqual([
				expect.objectContaining({
					purchaseOrderLineId: LINE_A,
					incomingQuantity: '3.000000',
					incomingChange: '-3.000000'
				})
			]);
		});
	});

	describe('a receipt reversed', () => {
		beforeEach(async () => {
			h = await harness();
		});

		it('appends purchasing.goods_receipt.reversed, giving back what the receipt had taken off the incoming figure', async () => {
			const posting = await h.receipts.receive(delivery());

			await h.receipts.reverse(posting.id, 'Wrong pallet');

			const events = await h.events();
			const reversal = events[1];

			expect(events.map((event) => event.eventName)).toEqual([
				PurchasingEvents.GOODS_RECEIPT_POSTED,
				PurchasingEvents.GOODS_RECEIPT_REVERSED
			]);
			expect(reversal.aggregateId).toBe(posting.id);
			expect(reversal.payload).toEqual(
				expect.objectContaining({
					goodsReceiptId: posting.id,
					status: 'CANCELED',
					canceledAt: expect.any(String),
					note: 'Wrong pallet',
					version: 2
				})
			);
			expect(reversal.payload.lines).toEqual([
				expect.objectContaining({
					purchaseOrderLineId: LINE_A,
					quantity: '4.000000',
					damagedQuantity: '1.000000'
				})
			]);
			expect(reversal.payload.purchaseOrders).toEqual([
				expect.objectContaining({ purchaseOrderId: ORDER, status: PurchaseOrderStatus.SENT })
			]);
			expect(reversal.payload.incoming).toEqual([
				expect.objectContaining({
					purchaseOrderLineId: LINE_A,
					incomingQuantity: '10.000000',
					incomingChange: '5.000000'
				})
			]);
		});

		it('answers the reversed receipt exactly as without an outbox', async () => {
			const withEvents = await h.receipts.reverse((await h.receipts.receive(delivery())).id);
			const plain = await harness({ withOutbox: false });

			try {
				const without = await plain.receipts.reverse((await plain.receipts.receive(delivery())).id);

				expect(Object.keys(withEvents).sort()).toEqual(Object.keys(without).sort());
				expect(withEvents.status).toBe(without.status);
				expect(withEvents.version).toBe(without.version);
			} finally {
				await plain.dataSource.destroy();
			}
		});

		it('leaves the receipt posted, with its counters, when the append fails', async () => {
			const posting = await h.receipts.receive(delivery());

			h.outbox.failing = true;

			await expect(h.receipts.reverse(posting.id)).rejects.toThrow('the outbox refused the row');
			expect((await h.row('goods_receipt', posting.id))?.status).toBe('POSTED');
			expect(Number((await h.row('purchase_order_line', LINE_A))?.receivedQuantity)).toBe(4);
			expect(Number((await h.row('purchase_order_line', LINE_A))?.damagedQuantity)).toBe(1);
			expect((await h.row('purchase_order', ORDER))?.status).toBe(PurchaseOrderStatus.PARTIALLY_RECEIVED);
			expect((await h.events()).map((event) => event.eventName)).toEqual([PurchasingEvents.GOODS_RECEIPT_POSTED]);
		});

		it('appends nothing when a receipt already reversed is reversed again', async () => {
			const posting = await h.receipts.receive(delivery());

			await h.receipts.reverse(posting.id);
			await h.receipts.reverse(posting.id);

			expect((await h.events()).map((event) => event.eventName)).toEqual([
				PurchasingEvents.GOODS_RECEIPT_POSTED,
				PurchasingEvents.GOODS_RECEIPT_REVERSED
			]);
		});
	});
});
