// cspell:ignore Aways
/**
 * `@gauzy/core` boots the whole application graph from its barrel — configuration, the ORM, the job
 * registry, the module scanner — none of which a receiving service needs and none of which is
 * available outside a running application. The seam is therefore doubled at the module boundary,
 * exactly as the catalogue and inventory packages' service specs do, and **the services under test are
 * the real ones**: the receipt service, the real line service it writes its lines through, the real
 * order and order-line services it moves the counters through, and the real term service it reads the
 * negotiated allowance from.
 */
jest.mock('@gauzy/core', () => {
	const { NotFoundException } = require('@nestjs/common');
	// The order service reaches the kernel's conditional write by name through this barrel, so a factory
	// that replaces the barrel has to answer for it. The double decides rather than succeeds.
	const { ApiErrorCode, commitVersionedUpdate } = require('../testing/versioned-write.double');

	/** A no-op decorator factory: the entities are declared but never mapped onto a database here. */
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(
			protected readonly typeOrmRepository: any,
			protected readonly mikroOrmRepository?: any
		) {}

		// The graph guard `create()` runs; the receipt services run it themselves before a transactional
		// write. Nothing in these fixtures names a row of another tenant, so it has nothing to refuse.
		async assertNestedGraphNotForeign(): Promise<void> {
			return undefined;
		}

		get ormType(): string {
			return 'typeorm';
		}

		async find(options: any = {}): Promise<any> {
			return this.typeOrmRepository.find(options);
		}

		async paginate(options: any = {}): Promise<any> {
			const [items, total] = await this.typeOrmRepository.findAndCount(options);

			return { items, total };
		}

		async findOneByIdString(id: any, options: any = {}): Promise<any> {
			if (!id) {
				throw new NotFoundException('The requested record was not found');
			}

			const record = await this.typeOrmRepository.findOne({
				...options,
				where: { ...(options.where ?? {}), id }
			});

			if (!record) {
				throw new NotFoundException('The requested record was not found');
			}

			return record;
		}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(id: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(id, partial);
		}

		async delete(criteria: any): Promise<any> {
			return this.typeOrmRepository.delete(criteria);
		}

		async softDelete(criteria: any): Promise<any> {
			return this.typeOrmRepository.softDelete(criteria);
		}
	}

	return {
		ApiErrorCode,
		commitVersionedUpdate,
		// The platform's own affected-row reader: the counters' conditional write is decided from what the
		// driver answered, so the reader is the real one rather than a second copy of it.
		readAffectedRows: jest.requireActual('@gauzy/core/src/lib/database/database.helper').readAffectedRows,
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
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		Organization: class Organization {},
		OrganizationVendor: class OrganizationVendor {},
		ProductVariant: class ProductVariant {},
		ProductVariantPrice: class ProductVariantPrice {},
		SequenceService: class SequenceService {},
		TenantSettingService: class TenantSettingService {},
		User: class User {},
		Warehouse: class Warehouse {},
		RequestContext: {
			currentUser: () => null,
			currentUserId: () => null,
			currentTenantId: () => null,
			currentOrganizationId: () => null,
			currentEmployeeId: () => null,
			hasPermission: () => false
		}
	};
});

/**
 * The configuration reads the process environment at import time; the dialect a transaction runs on is
 * read off the transaction itself, which the double below states.
 */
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

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import {
	Organization,
	OrganizationVendor,
	ProductVariant,
	ProductVariantPrice,
	RequestContext
} from '@gauzy/core';
import {
	GoodsReceiptStatus,
	PurchaseOrderStatus,
	PurchasingCodes,
	StockMovementKind
} from '../purchasing.types';
import { negateQuantity, sumQuantity } from '../purchasing.quantity';
import { VendorProductTermService } from '../vendor-product-term/vendor-product-term.service';
import { PurchaseOrderLineService } from '../purchase-order-line/purchase-order-line.service';
import { PurchaseOrderLine } from '../purchase-order-line/purchase-order-line.entity';
import { PurchaseOrderService } from '../purchase-order/purchase-order.service';
import { PurchaseOrder } from '../purchase-order/purchase-order.entity';
import { GoodsReceiptLine } from '../goods-receipt-line/goods-receipt-line.entity';
import { GoodsReceiptLineService } from '../goods-receipt-line/goods-receipt-line.service';
import { GoodsReceipt } from './goods-receipt.entity';
import { GoodsReceiptService } from './goods-receipt.service';

/**
 * Goods receipts: what physically arrived, and the stock movements that follow from it.
 *
 * The rule the service exists for is stated on the class and echoed by doc 05 §16.2:
 *
 * > receiving is bounded by what was ordered, within the allowance the line is received under. A line
 * > may not be pushed past its ordered quantity beyond that allowance, and the check is exact —
 * > quantities are compared as scaled integers, on the boundary, where a floating point comparison
 * > would give the wrong answer. A receipt that would exceed it is refused with
 * > `RECEIPT_OVER_TOLERANCE` and nothing is written.
 *
 * and the allowance itself is a chain §16.5 states as authoritative: what the caller states for this
 * delivery, then the fraction the line's own winning term negotiated, then the organization's
 * setting, then the order's own configured allowance, and none of them means no allowance at all.
 *
 * The other half is where the stock goes, and it is pinned here as a conservation rather than as a
 * call log: every good unit is a `RECEIPT` that increments the level; every damaged unit is a `DAMAGE`
 * that leaves the level unchanged, so "a damaged unit is recorded and never sellable" (I-64); and a
 * reversal writes a `WRITE_OFF` of **exactly** what the receipt added and puts the counters back, so
 * the order's outstanding figure returns to what it was.
 *
 * One invariant runs through the whole suite — doc 09 INV-20: `Σ line.quantity = Σ line.receivedQuantity
 * + Σ line.damagedQuantity + incomingQuantity` for every open purchase order. Each case asserts the
 * side of it that its situation can break.
 *
 * The service is constructed directly over in-memory tables with the real collaborating services
 * behind it.
 */

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORG = '00000000-0000-4000-8000-000000000002';
const OTHER_ORG = '00000000-0000-4000-8000-000000000003';
const RECEIVER = '00000000-0000-4000-8000-000000000060';
const VENDOR = 'vendor-1';
const WAREHOUSE = 'warehouse-1';
const OTHER_WAREHOUSE = 'warehouse-2';
const ORDER = 'order-1';
const ORDER_LINE = 'order-line-1';
const SECOND_ORDER_LINE = 'order-line-2';
const VARIANT = 'variant-1';
const SECOND_VARIANT = 'variant-2';

type Row = Record<string, any>;

interface ITables {
	goods_receipt: Row[];
	goods_receipt_line: Row[];
	purchase_order: Row[];
	purchase_order_line: Row[];
	vendor_product_term: Row[];
	organization_vendor: Row[];
	product_variant: Row[];
	product_variant_price: Row[];
	organization: Row[];
}

/**
 * The in-memory stand-in for one table's TypeORM repository.
 *
 * @param tables The whole datastore.
 * @param tableName The table this repository writes.
 * @param options.detached Whether a read hands back a detached copy. It does, for every table, because
 * that is what TypeORM does: `findOne` builds a fresh entity per read and there is no identity map to
 * hand the caller back the object it already holds. The receipt-line table used to be aliased here, on
 * the reasoning that a line is stamped and read again inside one operation — and that alias hid a real
 * defect, because `stampMovement` writes the movement id onto ITS OWN copy of the row and the put-away
 * a few lines later read the caller's untouched one. Under the alias the two were the same object and
 * the suite saw a link that production never made.
 */
function repository(
	tables: ITables,
	tableName: keyof ITables,
	options: { detached?: boolean; onWrite?: (table: keyof ITables) => void } = {}
) {
	const detached = options.detached ?? true;
	const wrote = () => options.onWrite?.(tableName);
	let sequence = 0;
	const rows = () => tables[tableName].filter((row) => !row.deletedAt);
	const same = (left: unknown, right: unknown) => String(left ?? '') === String(right ?? '');
	const matches = (row: Row, where: Row = {}): boolean =>
		Object.entries(where ?? {}).every(([field, expected]) => {
			// TypeORM drops an `undefined` member from the condition rather than matching nothing.
			if (expected === undefined) {
				return true;
			}

			if (expected instanceof FindOperator && expected.type === 'isNull') {
				return row[field] === null || row[field] === undefined;
			}

			if (expected instanceof FindOperator && expected.type === 'in') {
				return (expected.value as unknown[]).some((candidate) => same(row[field], candidate));
			}

			if (Array.isArray(expected)) {
				return expected.some((candidate) => same(row[field], candidate));
			}

			if (expected instanceof Date || row[field] instanceof Date) {
				return new Date(expected as never).getTime() === new Date(row[field] ?? 0).getTime();
			}

			return same(row[field], expected);
		});
	const sorted = (found: Row[], order?: Record<string, 'ASC' | 'DESC'>) => {
		const columns = Object.keys(order ?? {});

		if (!columns.length) {
			return found;
		}

		return [...found].sort((left, right) => {
			for (const column of columns) {
				if (left[column] === right[column]) {
					continue;
				}

				const direction = order?.[column] === 'DESC' ? -1 : 1;

				return (left[column] > right[column] ? 1 : -1) * direction;
			}

			return 0;
		});
	};

	return {
		rows,
		all: () => tables[tableName],
		// A read hands back a detached entity: only `save` writes.
		find: async (requestOptions: any = {}) =>
			sorted(
				rows()
					.filter((row) => matches(row, requestOptions.where))
					.map((row) => (detached ? { ...row } : row)),
				requestOptions.order
			),
		findOne: async (requestOptions: any = {}) => {
			const found = rows().find((row) => matches(row, requestOptions.where));

			if (!found) {
				return null;
			}

			const answer = detached ? { ...found } : found;

			// A `relations` read is what a detail view asks for, and the ORM attaches the rows it was asked
			// for: a double that ignored the option would make "the receipt returns its lines" unassertable.
			if (tableName === 'goods_receipt' && requestOptions.relations?.lines) {
				answer.lines = tables.goods_receipt_line.filter(
					(row) => !row.deletedAt && same(row.receiptId, found.id)
				);
			}

			return answer;
		},
		findAndCount: async (requestOptions: any = {}) => {
			const items = rows().filter((row) => matches(row, requestOptions.where));

			return [items, items.length];
		},
		count: async (requestOptions: any = {}) => rows().filter((row) => matches(row, requestOptions.where)).length,
		create: (partial: any) => ({
			// The platform's own `create` stamps the tenant the request carries onto the row it writes, and
			// every read below filters by it.
			...(partial.tenantId === undefined ? { tenantId: RequestContext.currentTenantId() } : {}),
			...(partial.organizationId === undefined ? { organizationId: RequestContext.currentOrganizationId() } : {}),
			...partial
		}),
		save: async (rowOrRows: any) => {
			wrote();

			const list = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];

			for (const entity of list) {
				if (entity.id) {
					const index = tables[tableName].findIndex((row) => same(row.id, entity.id));

					if (index >= 0) {
						tables[tableName][index] = { ...tables[tableName][index], ...entity };
						continue;
					}
				}

				// Generated ids carry an infix, so one can never collide with an id a fixture seeded.
				entity.id = `${String(tableName)}-new-${++sequence}`;
				tables[tableName].push(entity);
			}

			return Array.isArray(rowOrRows) ? list : list[0];
		},
		update: async (criteria: any, partial: any) => {
			// A conditional write is a WHERE, not an id: `commitVersionedUpdate` predicates its statement on
			// the version and the tenant scope too, and a double that matched on the id alone would report
			// every conditional write as landing.
			wrote();

			const where = typeof criteria === 'string' ? { id: criteria } : (criteria ?? {});
			const matching = tables[tableName].filter((row) => matches(row, where));

			for (const row of matching) {
				Object.assign(row, partial);
			}

			return { affected: matching.length };
		},
		softDelete: async (criteria: any) => {
			const where = typeof criteria === 'string' ? { id: criteria } : criteria;
			const matching = tables[tableName].filter((row) => matches(row, where));

			for (const row of matching) {
				row.deletedAt = new Date();
			}

			return { affected: matching.length };
		},
		delete: async (criteria: any) => {
			const id = typeof criteria === 'string' ? criteria : criteria?.id;
			const index = tables[tableName].findIndex((row) => same(row.id, id));

			if (index >= 0) {
				tables[tableName].splice(index, 1);
			}

			return { affected: index >= 0 ? 1 : 0 };
		}
	};
}

/** One `purchase_order` row, as the services read it. */
const orderRow = (id: string, overrides: Row = {}): Row => ({
	id,
	tenantId: TENANT,
	organizationId: ORG,
	number: `PO-${id}`,
	vendorId: VENDOR,
	warehouseId: WAREHOUSE,
	status: PurchaseOrderStatus.SENT,
	currency: 'USD',
	subtotal: '0',
	discountTotal: '0',
	taxTotal: '0',
	shippingTotal: '0',
	grandTotal: '0',
	version: 1,
	...overrides
});

/** One `purchase_order_line` row, as the services read it. */
const lineRow = (id: string, overrides: Row = {}): Row => ({
	id,
	tenantId: TENANT,
	organizationId: ORG,
	purchaseOrderId: ORDER,
	variantId: VARIANT,
	quantity: '10.000000',
	conversionFactor: '1',
	receivedQuantity: '0',
	damagedQuantity: '0',
	billedQuantity: '0',
	unitCost: '4.000000',
	discountTotal: '0',
	total: '40.000000',
	createdAt: `2026-01-01T00:00:0${id.length % 10}.000Z`,
	...overrides
});

/** One incoming movement, as the ledger capability saw it. */
interface IMovement {
	warehouseId: string;
	variantId: string;
	quantity: string;
	kind: StockMovementKind;
	referenceType: string;
	referenceId: string;
	batchNumber?: string;
	binId?: string;
	eventOnly?: boolean;
}

/** A move between two positions of the location that the warehouse made itself, outside purchasing. */
interface IRelocation {
	variantId: string;
	fromBinId?: string;
	toBinId?: string;
	quantity: string;
}

/** One put-away, as the ledger capability saw it. */
interface IPutAway {
	warehouseId: string;
	binId: string;
	variantId: string;
	quantity: string;
	stockMovementId?: string;
	referenceId: string;
}

/**
 * Builds the receipt service over one in-memory store, with the real collaborating services behind it.
 *
 * @param options.orders The orders the fixture starts with.
 * @param options.lines The order lines the fixture starts with.
 * @param options.terms The negotiated terms the fixture starts with.
 * @param options.receipts The receipts the fixture starts with.
 * @param options.receiptLines The receipt lines the fixture starts with.
 * @param options.setting The organization's standing over-receipt allowance.
 * @param options.withLedger Whether the inventory capability is registered.
 * @param options.numberSeries Whether the organization has a `RECEIPT` series.
 */
function receiptFixture(
	options: {
		orders?: Row[];
		lines?: Row[];
		terms?: Row[];
		receipts?: Row[];
		receiptLines?: Row[];
		setting?: string | null;
		withLedger?: boolean;
		numberSeries?: boolean;
		dialect?: 'postgres' | 'sqlite';
		failMovement?: boolean;
		crashAt?: string;
		/** What the ledger already holds, for a fixture that continues another one's history. */
		ledger?: { movements?: IMovement[]; putAways?: IPutAway[] };
	} = {}
) {
	const dialect = options.dialect ?? 'postgres';

	/**
	 * A process that stops part way through.
	 *
	 * `crashAt` names a step — `write:<table>` for the first write to a table, `movement:<KIND>` for the
	 * first stock movement of a kind, `put-away` — and the process stops there: that step throws, and so
	 * does every step after it, so no in-process `catch` can repair anything on the way out, which is
	 * exactly what a process that died cannot do. A transaction that was open is rolled back, as the
	 * database rolls back the transaction of a connection that went away. `restart()` is the next process.
	 */
	const crash = { at: options.crashAt, stopped: false };
	const checkpoint = (step: string): void => {
		if (crash.stopped) {
			throw new Error(`PROCESS_STOPPED: ${step} was never reached`);
		}

		if (crash.at === step) {
			crash.stopped = true;
			crash.at = undefined;

			throw new Error(`PROCESS_STOPPED at ${step}`);
		}
	};
	const writeTo = (table: keyof ITables) => checkpoint(`write:${String(table)}`);
	const tables: ITables = {
		goods_receipt: [...(options.receipts ?? [])],
		goods_receipt_line: [...(options.receiptLines ?? [])],
		purchase_order: [...(options.orders ?? [orderRow(ORDER)])],
		purchase_order_line: [
			...(options.lines ?? [lineRow(ORDER_LINE), lineRow(SECOND_ORDER_LINE, { variantId: SECOND_VARIANT })])
		],
		vendor_product_term: [...(options.terms ?? [])],
		organization_vendor: [
			{ id: VENDOR, tenantId: TENANT, organizationId: ORG, name: 'Supplier', currency: 'USD', isActive: true }
		],
		product_variant: [
			{ id: VARIANT, tenantId: TENANT, organizationId: ORG },
			{ id: SECOND_VARIANT, tenantId: TENANT, organizationId: ORG }
		],
		product_variant_price: [],
		organization: [{ id: ORG, tenantId: TENANT, currency: 'USD' }]
	};
	/** The rows held `FOR UPDATE`, each with the promise that settles when its holder's transaction ends. */
	const rowLocks = new Map<string, Promise<void>>();
	const acquire = async (key: string, held: Array<() => void>): Promise<void> => {
		while (rowLocks.has(key)) {
			await rowLocks.get(key);
		}

		let release: () => void = () => undefined;
		rowLocks.set(key, new Promise<void>((resolve) => (release = resolve)));
		held.push(() => {
			rowLocks.delete(key);
			release();
		});
	};

	/**
	 * The manager the services hand their reads and, inside a transaction, their writes.
	 *
	 * Inside a transaction an order line read `pessimistic_write` is held until the transaction ends when
	 * the dialect is `postgres`, as `FOR UPDATE` holds it, and a second transaction asking for it waits;
	 * under `sqlite` no row lock is taken, which leaves the conditional write as the only guard. Every
	 * write is undone when the transaction's work throws, from an undo log, so a transaction that fails
	 * never takes back what another one committed meanwhile. A conditional write is a WHERE: every member
	 * of its criteria has to hold for the row to change.
	 */
	/** The tables the purchasing entities are stored in, as a transaction's manager is handed them. */
	const tableOf = (entity: unknown): keyof ITables | undefined =>
		entity === PurchaseOrderLine
			? 'purchase_order_line'
			: entity === PurchaseOrder
				? 'purchase_order'
				: entity === GoodsReceipt
					? 'goods_receipt'
					: entity === GoodsReceiptLine
						? 'goods_receipt_line'
						: undefined;
	let transactionalSequence = 0;

	const managerFor = (undo: Array<() => void> = [], held: Array<() => void> = []): any => {
		const restore = (row: Row) => {
			const before = { ...row };

			undo.push(() => {
				Object.keys(row).forEach((key) => delete row[key]);
				Object.assign(row, before);
			});
		};
		const manager: any = {
			connection: { options: { type: dialect } },
			// What a ledger that joins this transaction registers, so its writes roll back with it.
			onRollback: (step: () => void) => undo.push(step),
			transaction: async (run: (transactional: any) => Promise<any>) => {
				const ownUndo: Array<() => void> = [];
				const ownHeld: Array<() => void> = [];

				try {
					return await run(managerFor(ownUndo, ownHeld));
				} catch (error) {
					ownUndo.reverse().forEach((step) => step());

					throw error;
				} finally {
					ownHeld.forEach((releaseLock) => releaseLock());
				}
			},
			create: (_entity: unknown, partial: Row) => ({ ...partial }),
			save: async (entity: unknown, row: Row) => {
				const table = tableOf(entity);

				if (!table) {
					throw new Error('the in-memory double was handed an entity it does not know');
				}

				writeTo(table);

				const existing = row.id ? tables[table].find((one) => String(one.id) === String(row.id)) : undefined;

				if (existing) {
					restore(existing);
					Object.assign(existing, row);

					return { ...existing };
				}

				const inserted = { ...row, id: `${String(table)}-tx-${++transactionalSequence}` };

				tables[table].push(inserted);
				undo.push(() => tables[table].splice(tables[table].indexOf(inserted), 1));

				return { ...inserted };
			},
			// A conditional write is a WHERE: every member of its criteria has to hold for the row to change.
			update: async (entity: unknown, criteria: any, partial: Row) => {
				const table = tableOf(entity);

				if (!table) {
					throw new Error('the in-memory double was handed an entity it does not know');
				}

				writeTo(table);

				const matching = repository(tables, table, { detached: false }).rows().filter((one) =>
					Object.entries(criteria ?? {}).every(([field, expected]) =>
						expected instanceof FindOperator && expected.type === 'isNull'
							? one[field] === null || one[field] === undefined
							: expected === undefined || String(one[field] ?? '') === String(expected ?? '')
					)
				);

				for (const row of matching) {
					restore(row);
					Object.assign(row, partial);
				}

				return { affected: matching.length };
			},
			find: async (entity: unknown, findOptions: any = {}) => {
				const table = tableOf(entity);

				if (!table) {
					throw new Error('the in-memory double was handed an entity it does not know');
				}

				return repository(tables, table).find(findOptions);
			},
			findOne: async (entity: unknown, findOptions: any = {}) => {
				const table = tableOf(entity);

				if (table) {
					if (findOptions.lock?.mode === 'pessimistic_write' && dialect === 'postgres') {
						await acquire(`${String(table)}:${String(findOptions.where?.id)}`, held);
					}

					return repository(tables, table).findOne(findOptions);
				}
				if (entity === OrganizationVendor) {
					return repository(tables, 'organization_vendor').findOne(findOptions);
				}
				if (entity === ProductVariant) {
					return repository(tables, 'product_variant').findOne(findOptions);
				}
				if (entity === ProductVariantPrice) {
					return null;
				}
				if (entity === Organization) {
					return repository(tables, 'organization').findOne(findOptions);
				}

				throw new Error('the in-memory double was handed an entity it does not know');
			},
			count: async (entity: unknown, findOptions: any = {}) => {
				if (entity !== PurchaseOrderLine) {
					throw new Error('the in-memory double was handed an entity it does not know');
				}

				return repository(tables, 'purchase_order_line').count(findOptions);
			}
		};

		return manager;
	};

	const termRepository = repository(tables, 'vendor_product_term');

	Object.assign(termRepository, { manager: managerFor() });

	const termService = new VendorProductTermService(termRepository as never, {} as never);
	const lineRepository = repository(tables, 'purchase_order_line', { onWrite: writeTo });

	Object.assign(lineRepository, { manager: managerFor() });

	const orderLineService = new PurchaseOrderLineService(lineRepository as never, {} as never, termService);
	const orderRepository = repository(tables, 'purchase_order', { onWrite: writeTo });

	Object.assign(orderRepository, { manager: managerFor() });

	const sequenceService = {
		allocate: async (key: string) => {
			if (options.numberSeries === false) {
				/*
				 * The real allocator answers a key it has no active series for with a `NotFoundException`
				 * — "no numbering series is configured" — and the services map exactly that to their own
				 * `*_SEQUENCE_MISSING` code. A double that threw a plain `Error` would be testing a
				 * refusal the platform never raises, and would pass while the mapping was wrong.
				 */
				throw new NotFoundException(`no series configured for ${key}`);
			}

			return { formatted: 'GR-000001', key };
		}
	};
	const orderService = new PurchaseOrderService(
		orderRepository as never,
		{} as never,
		orderLineService,
		sequenceService as never
	);

	const receiptLineRepository = repository(tables, 'goods_receipt_line', { onWrite: writeTo });
	const receiptLineService = new GoodsReceiptLineService(receiptLineRepository as never, {} as never);
	const settingsAsked: string[][] = [];
	const tenantSettingService = {
		getResolvedSettings: async (keys: string[]) => {
			settingsAsked.push(keys);

			if (options.setting === null || options.setting === undefined) {
				return {};
			}

			return { [keys[0]]: options.setting };
		}
	};
	const movements: IMovement[] = [...(options.ledger?.movements ?? [])];
	const putAways: IPutAway[] = [...(options.ledger?.putAways ?? [])];
	const relocations: IRelocation[] = [];

	/**
	 * What one position of the location holds of a variant, derived as the ledger derives it: the sum of
	 * what was recorded at it. A movement is recorded at its bin, or at the unaddressed position when it
	 * names none; an event-only movement moves nothing; a put-away leaves the unaddressed position for its
	 * bin; a relocation leaves one position for another.
	 *
	 * @param variantId The variant.
	 * @param binId The bin, or none for the unaddressed position.
	 * @returns The position's balance.
	 */
	const positionBalance = (variantId: string, binId?: string | null): string => {
		const at = (candidate?: string | null) => String(candidate ?? '') === String(binId ?? '');
		const parts: string[] = [];

		for (const movement of movements) {
			if (movement.variantId === variantId && at(movement.binId) && !movement.eventOnly) {
				parts.push(movement.quantity);
			}
		}

		for (const walk of putAways) {
			if (walk.variantId === variantId && at(undefined)) {
				parts.push(negateQuantity(walk.quantity));
			}
			if (walk.variantId === variantId && at(walk.binId)) {
				parts.push(walk.quantity);
			}
		}

		for (const move of relocations) {
			if (move.variantId === variantId && at(move.fromBinId)) {
				parts.push(negateQuantity(move.quantity));
			}
			if (move.variantId === variantId && at(move.toBinId)) {
				parts.push(move.quantity);
			}
		}

		return sumQuantity(parts);
	};

	/** What the level holds of a variant: every position together, as the ledger's invariant states. */
	const levelOf = (variantId: string): string =>
		sumQuantity([
			...movements.filter((movement) => movement.variantId === variantId && !movement.eventOnly).map((movement) => movement.quantity)
		]);
	const inventory =
		options.withLedger === false
			? undefined
			: {
					// Like the real ledger, a movement handed a transaction is written on it, and goes when it rolls back.
					recordMovement: async (request: IMovement, transaction?: any) => {
						checkpoint(`movement:${request.kind}`);

						if (options.failMovement) {
							throw new Error('the ledger refused the movement');
						}

						movements.push(request);
						transaction?.onRollback?.(() => movements.splice(movements.indexOf(request), 1));

						return { movementId: `movement-${movements.length}`, quantityAfter: request.quantity };
					},
					putAway: async (request: IPutAway, transaction?: any) => {
						checkpoint('put-away');
						putAways.push(request);
						transaction?.onRollback?.(() => putAways.splice(putAways.indexOf(request), 1));

						return { transferOutMovementId: 'out-1', transferInMovementId: 'in-1' };
					},
					// Read as the ledger reads it on the caller's transaction: it counts what that transaction wrote.
					readPositionBalance: async (query: { variantId: string; binId?: string | null }) =>
						positionBalance(query.variantId, query.binId)
			  };
	const receiptRepository = repository(tables, 'goods_receipt', { onWrite: writeTo });

	Object.assign(receiptRepository, { manager: managerFor() });

	const service = new GoodsReceiptService(
		receiptRepository as never,
		{} as never,
		receiptLineService,
		orderService,
		orderLineService,
		termService,
		tenantSettingService as never,
		sequenceService as never,
		inventory as never
	);

	return {
		service,
		receiptLineService,
		tables,
		movements,
		putAways,
		settingsAsked,
		/** What a position of the location holds of a variant: a bin, or none for the unaddressed position. */
		position: (variantId: string, binId?: string) => Number(positionBalance(variantId, binId)),
		/** What the location holds of a variant, all positions together. */
		level: (variantId: string) => Number(levelOf(variantId)),
		/** A move the warehouse makes itself, between two positions of the location. */
		relocate: (move: IRelocation) => relocations.push(move),
		/** The next process: the stopped one is gone, and nothing it held is held any more. */
		restart: () => {
			crash.stopped = false;
			crash.at = undefined;
		},
		order: (id: string = ORDER) => tables.purchase_order.find((row) => row.id === id),
		orderLine: (id: string) => tables.purchase_order_line.find((row) => row.id === id),
		linesOf: (id: string) => tables.goods_receipt_line.filter((row) => row.receiptId === id && !row.deletedAt),
		liveLines: () => tables.goods_receipt_line.filter((row) => !row.deletedAt)
	};
}

describe('GoodsReceiptService — receiving goods (doc 09 §9.4)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	/**
	 * The receipt-line writer had the returns package's item-32 defect: `super.create` was handed no organization,
	 * so every receipt line was written with `organizationId = NULL` while `findForReceipt` filters by the caller's
	 * organization. The fixture's `create` stamps the request's organization onto a row that states none; this
	 * reads what the writer hands the base class instead.
	 */
	it('writes every receipt line with the receipt’s tenant and organization', async () => {
		// The lines are written on the receipt's transaction rather than through the base class's `create`,
		// so what is read is the row as it was stored: a line the writer handed no organization would be
		// stored with none, whatever a base class would have stamped.
		const fixture = receiptFixture();

		await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '8', damagedQuantity: '1' }]
		});

		const lines = fixture.liveLines();

		expect(lines).toHaveLength(1);
		expect(lines[0]).toEqual(expect.objectContaining({ tenantId: TENANT, organizationId: ORG }));
	});

	it('records a delivery, its movements, the counters and the order’s new status', async () => {
		const fixture = receiptFixture();

		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '8', damagedQuantity: '1' }]
		});

		expect(receipt).toMatchObject({
			purchaseOrderId: ORDER,
			warehouseId: WAREHOUSE,
			number: 'GR-000001',
			status: GoodsReceiptStatus.POSTED,
			receivedByUserId: RECEIVER,
			version: 1,
			movementIds: ['movement-1', 'movement-2'],
			receivedQuantity: '8.000000',
			damagedQuantity: '1.000000',
			outstandingQuantity: '11.000000'
		});
		// The delivery's own counter is the order's, and the two lines' remainders are summed.
		expect(receipt.purchaseOrderStatus).toBe(PurchaseOrderStatus.PARTIALLY_RECEIVED);
		expect(receipt.purchaseOrderStatuses).toEqual({ [ORDER]: PurchaseOrderStatus.PARTIALLY_RECEIVED });

		// One movement per line and disposition, and the line carries the one it produced.
		expect(fixture.movements.map((movement) => [movement.kind, movement.quantity])).toEqual([
			[StockMovementKind.RECEIPT, '8.000000'],
			[StockMovementKind.DAMAGE, '1.000000']
		]);
		for (const movement of fixture.movements) {
			expect(movement).toMatchObject({
				warehouseId: WAREHOUSE,
				variantId: VARIANT,
				referenceType: 'GOODS_RECEIPT'
			});
		}

		const [written] = fixture.linesOf(receipt.id);

		expect(written).toMatchObject({
			purchaseOrderLineId: ORDER_LINE,
			variantId: VARIANT,
			quantity: '8.000000',
			damagedQuantity: '1.000000',
			unitCost: '4.000000',
			// Set once, immediately, which is what makes a replayed receipt detectable.
			stockMovementId: 'movement-1'
		});

		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({
			receivedQuantity: '8.000000',
			damagedQuantity: '1.000000'
		});
	});

	it('conserves the order: what arrived, plus what is outstanding, is what was ordered', async () => {
		// Doc 09 INV-20, over two lines: `Σ quantity = Σ received + Σ damaged + incomingQuantity`.
		const fixture = receiptFixture();

		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '8', damagedQuantity: '1' }]
		});

		const ordered = fixture.tables.purchase_order_line.reduce((total, line) => total + Number(line.quantity), 0);
		const settled = fixture.tables.purchase_order_line.reduce(
			(total, line) => total + Number(line.receivedQuantity) + Number(line.damagedQuantity),
			0
		);

		expect(settled + Number(receipt.outstandingQuantity)).toBe(ordered);
	});

	it('refuses a delivery with no lines at all', async () => {
		const fixture = receiptFixture();

		await expect(fixture.service.receive({ purchaseOrderId: ORDER, lines: [] })).rejects.toBeInstanceOf(
			BadRequestException
		);
		await expect(fixture.service.receive({ purchaseOrderId: ORDER } as never)).rejects.toThrow(
			/needs at least one line/
		);
		expect(fixture.tables.goods_receipt).toEqual([]);
	});

	it('refuses a line whose order line names no unit', async () => {
		const fixture = receiptFixture({ lines: [lineRow(ORDER_LINE, { variantId: undefined })] });

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				warehouseId: WAREHOUSE,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).rejects.toThrow(/PURCHASE_ORDER_LINE_VARIANT_MISSING/);
		expect(fixture.tables.goods_receipt).toEqual([]);
	});

	it('refuses a line the caller cannot receive against', async () => {
		const fixture = receiptFixture();

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				// The location is stated so the delivery reaches the line checks rather than the location guard.
				warehouseId: WAREHOUSE,
				lines: [{ purchaseOrderLineId: 'no-such-line', quantity: '1' }]
			})
		).rejects.toThrow(/PURCHASE_ORDER_LINE_NOT_FOUND/);
		expect(fixture.tables.goods_receipt).toEqual([]);
		expect(fixture.movements).toEqual([]);
	});

	// A delivery that is anchored to an order and names a line that does not resolve is answered with
	// the *line* refusal rather than the location one. Every order the delivery touches is discovered
	// through its lines, so a delivery whose line resolves to nothing has no order to inherit a location
	// from — and an operator told "a goods receipt must name the location the goods arrived at" for a
	// keying error in the line is sent to fix something that is not wrong. `resolveLines` documents the
	// correct answer itself: "@throws NotFoundException when a line is not one the caller may receive
	// against."
	// (`goods-receipt.service.ts`, `resolveNamedLines` — asked in `receive` before `resolveWarehouse`.)
	it('names the line a delivery cannot resolve, not the location it did not state', async () => {
		const fixture = receiptFixture();

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: 'no-such-line', quantity: '1' }]
			})
		).rejects.toThrow(/PURCHASE_ORDER_LINE_NOT_FOUND/);
	});

	it('refuses a line that carries no quantity at all', async () => {
		// A delivery of nothing is not a delivery; the check is on what arrived, good and damaged together.
		const fixture = receiptFixture();

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '0', damagedQuantity: '0' }]
			})
		).rejects.toThrow(/received with no quantity at all/);
		expect(fixture.tables.goods_receipt).toEqual([]);
		expect(fixture.movements).toEqual([]);
	});

	it.each([
		{ quantity: '-1', damagedQuantity: '2' },
		{ quantity: '2', damagedQuantity: '-1' }
	])('refuses a negative part of a delivery, whatever the other part brings: %j', async (stated) => {
		// The two parts move different counters and different stock, so one cannot be netted against the other.
		const fixture = receiptFixture();

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [
					{ purchaseOrderLineId: ORDER_LINE, quantity: '2', damagedQuantity: '2' },
					{ purchaseOrderLineId: ORDER_LINE, ...stated }
				]
			})
		).rejects.toThrow(/received in a negative quantity/);
		expect(fixture.tables.goods_receipt).toEqual([]);
		expect(fixture.movements).toEqual([]);
	});

	it('refuses an order nothing may be received against yet', async () => {
		const fixture = receiptFixture({ orders: [orderRow(ORDER, { status: PurchaseOrderStatus.DRAFT })] });

		await expect(
			fixture.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }] })
		).rejects.toThrow(/PURCHASE_ORDER_NOT_SENT/);
		expect(fixture.tables.goods_receipt).toEqual([]);
	});

	it('refuses a delivery anchored to an order when a line belongs to another one', async () => {
		const fixture = receiptFixture({
			orders: [orderRow(ORDER), orderRow('another-order')],
			lines: [lineRow(ORDER_LINE), lineRow(SECOND_ORDER_LINE, { purchaseOrderId: 'another-order' })]
		});

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [
					{ purchaseOrderLineId: ORDER_LINE, quantity: '1' },
					{ purchaseOrderLineId: SECOND_ORDER_LINE, quantity: '1' }
				]
			})
		).rejects.toThrow(/RECEIPT_ORDER_MISMATCH/);
		expect(fixture.tables.goods_receipt).toEqual([]);
	});

	it('refuses a receipt raised against an order version that has since moved', async () => {
		const fixture = receiptFixture({ orders: [orderRow(ORDER, { version: 4 })] });

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				expectedVersion: 3,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).rejects.toThrow(/PURCHASE_ORDER_VERSION_CONFLICT/);
	});
});

describe('GoodsReceiptService — the over-shipment allowance a line is received under', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	it('accepts a delivery that fits exactly, and refuses one storage unit past the ceiling', async () => {
		// The check is exact and sits exactly on the boundary, which is where a floating point comparison
		// would give the wrong answer.
		const fixture = receiptFixture();

		const exact = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '10' }]
		});

		expect(exact.purchaseOrderStatuses[ORDER]).toBe(PurchaseOrderStatus.PARTIALLY_RECEIVED);

		const over = receiptFixture();

		await expect(
			over.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '10.000001' }]
			})
		).rejects.toThrow(new RegExp(PurchasingCodes.RECEIPT_OVER_TOLERANCE));
		// Nothing at all was written by the refusal.
		expect(over.tables.goods_receipt).toEqual([]);
		expect(over.tables.goods_receipt_line).toEqual([]);
		expect(over.movements).toEqual([]);
		expect(over.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '0', damagedQuantity: '0' });
	});

	it('lets a stated allowance cover the over-shipment, and refuses one unit past it', async () => {
		// A ten-per-cent allowance on ten units is a ceiling of eleven.
		const fixture = receiptFixture();

		const inside = await fixture.service.receive({
			purchaseOrderId: ORDER,
			overReceiptTolerance: '0.1',
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '11' }]
		});

		expect(inside.receivedQuantity).toBe('11.000000');

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				overReceiptTolerance: '0.1',
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '0.000001' }]
			})
		).rejects.toThrow(new RegExp(PurchasingCodes.RECEIPT_OVER_TOLERANCE));
	});

	it('measures the ceiling against what was already received, not against this delivery alone', async () => {
		// Two deliveries of six against a line of ten: the second is refused, because six plus six passes
		// the ceiling however reasonable each delivery looks on its own.
		const fixture = receiptFixture();

		await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6' }]
		});

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6' }]
			})
		).rejects.toThrow(/6\.000000 has already been received/);

		// The remainder is what fits.
		const rest = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }]
		});

		expect(rest.receivedQuantity).toBe('4.000000');
	});

	it('resolves the allowance from the line’s own winning term when the caller states none', async () => {
		// The first step of the chain, and the reason it is a read of one column rather than a fresh
		// resolution: "a term renegotiated since the order was placed does not move the allowance the order
		// was raised under".
		const fixture = receiptFixture({
			terms: [
				{
					id: 'term-1',
					tenantId: TENANT,
					organizationId: ORG,
					vendorId: VENDOR,
					variantId: VARIANT,
					currency: 'USD',
					unitCost: '4.000000',
					minQuantity: '0.000000',
					overReceiptTolerancePercent: '0.25',
					priority: 100,
					status: 'ACTIVE'
				}
			],
			lines: [lineRow(ORDER_LINE, { vendorTermId: 'term-1' })]
		});

		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '12' }]
		});

		expect(receipt.receivedQuantity).toBe('12.000000');
		// The organization's setting was never consulted: the most specific statement won.
		expect(fixture.settingsAsked).toEqual([]);
	});

	it('falls through to the organization’s setting when the line’s term states none', async () => {
		const fixture = receiptFixture({
			terms: [
				{
					id: 'term-1',
					tenantId: TENANT,
					organizationId: ORG,
					vendorId: VENDOR,
					variantId: VARIANT,
					currency: 'USD',
					unitCost: '4.000000',
					minQuantity: '0.000000',
					priority: 100,
					status: 'ACTIVE'
				}
			],
			lines: [lineRow(ORDER_LINE, { vendorTermId: 'term-1' })],
			setting: '0.2'
		});

		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '11' }]
		});

		expect(receipt.receivedQuantity).toBe('11.000000');
		expect(fixture.settingsAsked).toEqual([['purchasing.overReceiptTolerancePercent']]);
	});

	it('falls through to the order’s own configured allowance last, and to none at all after that', async () => {
		const configured = receiptFixture({
			orders: [orderRow(ORDER, { metadata: { overReceiptTolerance: '0.5' } })]
		});
		const none = receiptFixture({ orders: [orderRow(ORDER, { metadata: {} })] });

		await expect(
			configured.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '14' }]
			})
		).resolves.toMatchObject({ receivedQuantity: '14.000000' });

		await expect(
			none.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '14' }]
			})
		).rejects.toThrow(new RegExp(PurchasingCodes.RECEIPT_OVER_TOLERANCE));
	});

	it('reads the allowance the line was priced under without failing when the term is gone', async () => {
		// "A receipt resolving its tolerance must not fail because the term behind a line has since been
		// retired and deleted: the chain falls through to the organization's setting instead."
		const fixture = receiptFixture({
			lines: [lineRow(ORDER_LINE, { vendorTermId: 'long-gone' })],
			setting: '0.1'
		});

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '11' }]
			})
		).resolves.toMatchObject({ receivedQuantity: '11.000000' });
	});
});

describe('GoodsReceiptService — where the stock goes (I-64, doc 09 §9.4)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	it('records damaged units without ever making them sellable', async () => {
		// "good quantity increments the level through a `RECEIPT` movement, damaged quantity writes a
		// `DAMAGE` movement that leaves the level unchanged — so a damaged unit is recorded and never
		// sellable."
		const fixture = receiptFixture();

		await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '0', damagedQuantity: '3' }]
		});

		expect(fixture.movements).toHaveLength(1);
		expect(fixture.movements[0]).toMatchObject({ kind: StockMovementKind.DAMAGE, quantity: '3.000000' });
		// The counters still record what arrived, so the order's outstanding figure moves.
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '0.000000', damagedQuantity: '3.000000' });
	});

	it('refuses to complete a delivery with units to move and no ledger registered', async () => {
		// "A receipt whose goods never became sellable is worse than a receipt that did not happen."
		const fixture = receiptFixture({ withLedger: false });

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).rejects.toThrow(/PURCHASING_INVENTORY_UNAVAILABLE/);
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '0' });
	});

	it('walks the good units into the bin a line names, linked to the movement they arrived under', async () => {
		const fixture = receiptFixture();

		await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4', warehouseBinId: 'bin-1', batchNumber: 'LOT-9' }]
		});

		expect(fixture.movements[0]).toMatchObject({ batchNumber: 'LOT-9' });
		expect(fixture.putAways).toEqual([
			expect.objectContaining({
				warehouseId: WAREHOUSE,
				binId: 'bin-1',
				variantId: VARIANT,
				quantity: '4.000000',
				stockMovementId: 'movement-1',
				referenceId: fixture.liveLines()[0].id
			})
		]);
	});

	it('does not put away a line that names no bin', async () => {
		const fixture = receiptFixture();

		await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }]
		});

		expect(fixture.putAways).toEqual([]);
	});
});

describe('GoodsReceiptService — the location and the orders a delivery touches', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	it('inherits the anchored order’s location and refuses a different one', async () => {
		// I-63: "a receipt's warehouse equals the warehouse of every order its lines belong to" —
		// receiving elsewhere is a transfer, not a receipt.
		const inherited = receiptFixture();
		const elsewhere = receiptFixture();

		const receipt = await inherited.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
		});

		expect(receipt.warehouseId).toBe(WAREHOUSE);

		await expect(
			elsewhere.service.receive({
				purchaseOrderId: ORDER,
				warehouseId: OTHER_WAREHOUSE,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).rejects.toThrow(/RECEIPT_WAREHOUSE_MISMATCH/);
	});

	it('requires a location on a consolidated delivery, which has no order to inherit one from', async () => {
		const fixture = receiptFixture();

		await expect(
			fixture.service.receive({ lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }] })
		).rejects.toThrow(/RECEIPT_WAREHOUSE_REQUIRED/);
		await expect(
			fixture.service.receive({
				warehouseId: WAREHOUSE,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).resolves.toMatchObject({ purchaseOrderId: undefined, warehouseId: WAREHOUSE });
	});

	it('receives one delivery covering several orders and recomputes each of them', async () => {
		// "a consolidated delivery is routine and the header column is a convenience anchor, not the
		// relation": every order the delivery touched gets its counters moved and its status recomputed.
		const fixture = receiptFixture({
			orders: [orderRow(ORDER), orderRow('another-order')],
			lines: [
				lineRow(ORDER_LINE, { quantity: '2.000000' }),
				lineRow(SECOND_ORDER_LINE, { purchaseOrderId: 'another-order', quantity: '4.000000' })
			]
		});

		const receipt = await fixture.service.receive({
			warehouseId: WAREHOUSE,
			lines: [
				{ purchaseOrderLineId: ORDER_LINE, quantity: '2' },
				{ purchaseOrderLineId: SECOND_ORDER_LINE, quantity: '3' }
			]
		});

		expect(receipt.purchaseOrderId).toBeUndefined();
		expect(receipt.purchaseOrderStatus).toBeUndefined();
		expect(receipt.purchaseOrderStatuses).toEqual({
			[ORDER]: PurchaseOrderStatus.RECEIVED,
			'another-order': PurchaseOrderStatus.PARTIALLY_RECEIVED
		});
		expect(receipt.outstandingQuantity).toBe('1.000000');
	});

	it('refuses a consolidated delivery against an order that was never sent, or one already received', async () => {
		// **The corrected contract: every order a delivery touches is checked with the same predicate.**
		// Only the anchored order used to reach `assertReceivable`; a consolidated delivery — the routine
		// case, which names no order — was gated on `CANCELED` and `CLOSED` alone. So a receipt with no
		// `purchaseOrderId` naming a line of a DRAFT order posted, wrote `RECEIPT` movements that
		// incremented stock, and moved that order from `DRAFT` straight to `PARTIALLY_RECEIVED` — around
		// the approval gate `send()` enforces — and the same call against a `RECEIVED` order received it
		// a second time.
		const draft = receiptFixture({ orders: [orderRow(ORDER, { status: PurchaseOrderStatus.DRAFT })] });
		const received = receiptFixture({ orders: [orderRow(ORDER, { status: PurchaseOrderStatus.RECEIVED })] });

		await expect(
			draft.service.receive({
				warehouseId: WAREHOUSE,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).rejects.toThrow(/PURCHASE_ORDER_NOT_SENT/);
		await expect(
			received.service.receive({
				warehouseId: WAREHOUSE,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).rejects.toThrow(/PURCHASE_ORDER_ALREADY_RECEIVED/);

		// Nothing was posted and no stock moved for either of them.
		expect(draft.tables.goods_receipt).toEqual([]);
		expect(received.tables.goods_receipt).toEqual([]);
		expect(draft.movements).toEqual([]);
		expect(received.movements).toEqual([]);
		expect(draft.order(ORDER)).toMatchObject({ status: PurchaseOrderStatus.DRAFT });
	});

	it('refuses a consolidated delivery whose line belongs to a finished order', async () => {
		const fixture = receiptFixture({
			orders: [orderRow(ORDER, { status: PurchaseOrderStatus.CANCELED })],
			lines: [lineRow(ORDER_LINE)]
		});

		await expect(
			fixture.service.receive({
				warehouseId: WAREHOUSE,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).rejects.toThrow(/PURCHASE_ORDER_INVALID_STATE/);
		expect(fixture.tables.goods_receipt).toEqual([]);
	});
});

describe('GoodsReceiptService — a further line, and a reversal (doc 09 §9.4)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	/** A posted receipt with one line of four against the first order line. */
	async function postedReceipt() {
		const fixture = receiptFixture();

		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }]
		});

		return { fixture, receipt };
	}

	it('records one further line against a posted receipt through the same checks', async () => {
		// A delivery that arrives in two lorries on one note: the second half goes through exactly the
		// ceiling and the same movement seam.
		const { fixture, receipt } = await postedReceipt();

		const updated = await fixture.service.recordLine(receipt.id, {
			purchaseOrderLineId: ORDER_LINE,
			quantity: '3'
		});

		expect(updated).toMatchObject({ receivedQuantity: '3.000000', outstandingQuantity: '13.000000' });
		expect(fixture.linesOf(receipt.id)).toHaveLength(2);
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '7.000000' });
		expect(fixture.movements).toHaveLength(2);
	});

	it('refuses a further line that would pass the ceiling', async () => {
		const { fixture, receipt } = await postedReceipt();

		await expect(
			fixture.service.recordLine(receipt.id, { purchaseOrderLineId: ORDER_LINE, quantity: '7' })
		).rejects.toThrow(new RegExp(PurchasingCodes.RECEIPT_OVER_TOLERANCE));
		expect(fixture.linesOf(receipt.id)).toHaveLength(1);
	});

	it('refuses a further line against a receipt that was reversed', async () => {
		const { fixture, receipt } = await postedReceipt();

		await fixture.service.reverse(receipt.id);

		await expect(
			fixture.service.recordLine(receipt.id, { purchaseOrderLineId: ORDER_LINE, quantity: '1' })
		).rejects.toThrow(/was reversed, so nothing further can be recorded/);
	});

	it('refuses a further line whose order is finished', async () => {
		const { fixture, receipt } = await postedReceipt();

		fixture.order(ORDER)!.status = PurchaseOrderStatus.CLOSED;

		await expect(
			fixture.service.recordLine(receipt.id, { purchaseOrderLineId: ORDER_LINE, quantity: '1' })
		).rejects.toThrow(/PURCHASE_ORDER_INVALID_STATE/);
	});

	it('refuses a further line that does not belong to the order the receipt is anchored to', async () => {
		const fixture = receiptFixture({
			orders: [orderRow(ORDER), orderRow('another-order')],
			lines: [lineRow(ORDER_LINE), lineRow(SECOND_ORDER_LINE, { purchaseOrderId: 'another-order' })]
		});

		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }]
		});

		await expect(
			fixture.service.recordLine(receipt.id, { purchaseOrderLineId: SECOND_ORDER_LINE, quantity: '1' })
		).rejects.toThrow(/RECEIPT_ORDER_MISMATCH/);
		expect(fixture.linesOf(receipt.id)).toHaveLength(1);
	});

	it('names a further line it cannot resolve, rather than the order the receipt is anchored to', async () => {
		// The same shape as the delivery path: the order a line belongs to is discovered through the line,
		// so a name that resolves to nothing would otherwise be answered as a line of another order — a
		// mismatch that does not exist, reported for a line that is simply not there.
		const { fixture, receipt } = await postedReceipt();

		await expect(
			fixture.service.recordLine(receipt.id, { purchaseOrderLineId: 'no-such-line', quantity: '1' })
		).rejects.toThrow(/PURCHASE_ORDER_LINE_NOT_FOUND/);
		expect(fixture.linesOf(receipt.id)).toHaveLength(1);
	});

	it('answers the line a single-line write produced', async () => {
		const { fixture, receipt } = await postedReceipt();

		const line = await fixture.service.recordSingleLine(receipt.id, {
			purchaseOrderLineId: ORDER_LINE,
			quantity: '2'
		});

		expect(line).toMatchObject({ purchaseOrderLineId: ORDER_LINE, quantity: '2.000000', receiptId: receipt.id });
	});

	it('reverses a receipt, taking exactly what it added back out of stock', async () => {
		// "Reversing it writes the compensating movements the ledger needs — a `WRITE_OFF` of exactly the
		// good quantity the receipt added, at the same location — puts the received counters back on the
		// orders' lines and refreshes those orders' statuses."
		const { fixture, receipt } = await postedReceipt();

		const reversed = await fixture.service.reverse(receipt.id, 'wrong delivery');

		expect(reversed).toMatchObject({
			status: GoodsReceiptStatus.CANCELED,
			note: 'wrong delivery',
			version: 2
		});
		expect(reversed.canceledAt).toBeInstanceOf(Date);
		expect(fixture.movements.map((movement) => [movement.kind, movement.quantity])).toEqual([
			[StockMovementKind.RECEIPT, '4.000000'],
			[StockMovementKind.WRITE_OFF, '-4.000000']
		]);
		// The counters are back where they were, and the order falls back to what the supplier confirmed.
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '0.000000', damagedQuantity: '0.000000' });
		expect(fixture.order(ORDER)).toMatchObject({ status: PurchaseOrderStatus.SENT });
	});

	it('takes the damaged units off the counters without writing a level movement for them', async () => {
		// "a compensating write-off would subtract units the level never gained."
		const fixture = receiptFixture();

		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '2', damagedQuantity: '3' }]
		});

		await fixture.service.reverse(receipt.id);

		expect(fixture.movements.map((movement) => movement.kind)).toEqual([
			StockMovementKind.RECEIPT,
			StockMovementKind.DAMAGE,
			StockMovementKind.WRITE_OFF
		]);
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '0.000000', damagedQuantity: '0.000000' });
	});

	it('refuses to reverse a delivery with units to take back and no ledger registered', async () => {
		const { fixture, receipt } = await postedReceipt();
		const withoutLedger = receiptFixture({
			receipts: [{ ...fixture.tables.goods_receipt[0] }],
			receiptLines: fixture.tables.goods_receipt_line.map((row) => ({ ...row })),
			withLedger: false
		});

		await expect(withoutLedger.service.reverse(receipt.id)).rejects.toThrow(
			/PURCHASING_INVENTORY_UNAVAILABLE/
		);
		expect(withoutLedger.tables.goods_receipt[0].status).toBe(GoodsReceiptStatus.POSTED);
	});

	it('treats reversing an already reversed receipt as a no-op', async () => {
		const { fixture, receipt } = await postedReceipt();

		await fixture.service.reverse(receipt.id, 'first');

		const again = await fixture.service.reverse(receipt.id, 'second');

		expect(again).toMatchObject({ status: GoodsReceiptStatus.CANCELED, note: 'first' });
		// One receipt, one compensating pair: a second reversal writes nothing.
		expect(fixture.movements).toHaveLength(2);
	});
});

describe('GoodsReceiptService — the figures a caller reads back', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	it('derives what an order is still waiting for from its own lines, floored at zero', async () => {
		// Derived rather than accumulated, so it cannot drift from the counters a reversal put back.
		const fixture = receiptFixture({
			lines: [
				lineRow(ORDER_LINE, { quantity: '10.000000', receivedQuantity: '4.000000' }),
				lineRow(SECOND_ORDER_LINE, { quantity: '5.000000', receivedQuantity: '4.000000', damagedQuantity: '1.000000' }),
				// An over-received line owes nothing rather than a negative quantity.
				lineRow('over-received', { quantity: '1.000000', receivedQuantity: '2.000000' })
			]
		});

		expect(await fixture.service.outstandingQuantity(ORDER)).toBe('6.000000');
	});

	it('answers an order nothing has arrived against with its whole ordered quantity', async () => {
		const fixture = receiptFixture();

		expect(await fixture.service.outstandingQuantity(ORDER)).toBe('20.000000');
	});

	it('names the missing numbering series rather than failing generically', async () => {
		const fixture = receiptFixture({ numberSeries: false });

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }]
			})
		).rejects.toThrow(/GOODS_RECEIPT_SEQUENCE_MISSING/);
		expect(fixture.tables.goods_receipt).toEqual([]);
	});

	it('reads a receipt with its lines, and refuses one that is not the caller’s', async () => {
		const fixture = receiptFixture({
			receipts: [
				{
					id: 'receipt-1',
					tenantId: TENANT,
					organizationId: ORG,
					number: 'GR-1',
					status: GoodsReceiptStatus.POSTED,
					warehouseId: WAREHOUSE,
					receivedAt: new Date(),
					version: 1
				},
				{
					id: 'theirs',
					tenantId: TENANT,
					organizationId: OTHER_ORG,
					number: 'GR-2',
					status: GoodsReceiptStatus.POSTED,
					warehouseId: WAREHOUSE,
					receivedAt: new Date(),
					version: 1
				}
			],
			receiptLines: [
				{
					id: 'receipt-line-1',
					tenantId: TENANT,
					organizationId: ORG,
					receiptId: 'receipt-1',
					purchaseOrderLineId: ORDER_LINE,
					variantId: VARIANT,
					quantity: '4.000000',
					damagedQuantity: '0'
				}
			]
		});

		const detailed = await fixture.service.findOneDetailed('receipt-1');

		expect(detailed.lines).toHaveLength(1);
		await expect(fixture.service.findOneDetailed('theirs')).rejects.toBeInstanceOf(NotFoundException);
		await expect(fixture.service.findOneDetailed('no-such-receipt')).rejects.toThrow(
			/GOODS_RECEIPT_NOT_FOUND/
		);
	});
});

/**
 * `PUT /goods-receipts/:id` and `PUT /goods-receipt-lines/:id` reach the generic update (handover 2026-09-20 §7.65
 * item 23 (b) and (c)).
 *
 * A receipt is born `POSTED`: its lines' movements are in the ledger and its order lines' received quantities have
 * moved. The receipt route's DTO declares the status, the cancellation, the order and the location, and the line
 * route strips everything a posting decided except the variant — so the generic update could cancel a receipt
 * without the compensating movements `reverse()` writes, re-point it at another order or location, and re-point a
 * line at another variant while its movement still stood for the first. The routes and their DTOs are unchanged;
 * the services refuse the change to what the posting was decided on and keep every other member writable.
 */
describe('GoodsReceiptService — a correction cannot move what a posted receipt was decided on', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	/** A posted receipt with one line of four against the first order line. */
	async function postedReceipt() {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }]
		});
		const stored = fixture.tables.goods_receipt.find((row) => row.id === receipt.id)!;
		const line = fixture.linesOf(receipt.id)[0];

		return { fixture, receipt, stored, line };
	}

	/** The generic update each route reached before the guard, called past it, for the controls. */
	const genericUpdate = (service: object, id: string, patch: Record<string, unknown>) =>
		(Object.getPrototypeOf(Object.getPrototypeOf(service)) as { update: Function }).update.call(service, id, patch);

	describe('the receipt (item 23 (b))', () => {
		it('control: the generic update cancelled a posted receipt with no compensating movement', async () => {
			const { fixture, receipt } = await postedReceipt();

			await genericUpdate(fixture.service, receipt.id, { status: 'CANCELED', canceledAt: new Date() });

			// The hole: the receipt says CANCELED, yet the stock it received is still on hand and the order line
			// still counts the four units as received — `reverse()` would have written a movement taking them back.
			expect(fixture.tables.goods_receipt[0]).toMatchObject({ status: 'CANCELED' });
			expect(fixture.movements).toHaveLength(1);
			expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '4.000000' });
		});

		it.each([
			['its status', () => ({ status: 'CANCELED' }), ['status']],
			['its cancellation', () => ({ canceledAt: new Date('2026-03-01T00:00:00.000Z') }), ['canceledAt']],
			['its order', () => ({ purchaseOrderId: 'order-2' }), ['purchaseOrderId']],
			['its location', () => ({ warehouseId: OTHER_WAREHOUSE }), ['warehouseId']],
			['its number', () => ({ number: 'GR-999999' }), ['number']],
			['when it was received', () => ({ receivedAt: new Date('2026-01-01T00:00:00.000Z') }), ['receivedAt']],
			['who received it', () => ({ receivedByUserId: '00000000-0000-4000-8000-0000000000ee' }), ['receivedByUserId']],
			['several at once', () => ({ status: 'CANCELED', warehouseId: OTHER_WAREHOUSE }), ['status', 'warehouseId']]
		])('refuses a change to %s, and writes nothing', async (_label, patch, fields) => {
			const { fixture, receipt, stored } = await postedReceipt();
			const before = { ...stored };

			await expect(fixture.service.update(receipt.id, patch() as never)).rejects.toMatchObject({
				status: 400,
				response: { code: 'GOODS_RECEIPT_IMMUTABLE', details: { goodsReceiptId: receipt.id, fields } }
			});

			expect(fixture.tables.goods_receipt[0]).toEqual(before);
			expect(fixture.movements).toHaveLength(1);
		});

		it('still corrects the receipt’s own fields, and accepts the decided ones restated as they are', async () => {
			const { fixture, receipt, stored } = await postedReceipt();

			await fixture.service.update(receipt.id, {
				status: stored.status,
				purchaseOrderId: stored.purchaseOrderId,
				warehouseId: stored.warehouseId,
				canceledAt: null,
				number: stored.number,
				// The same instant in another form, as a body states it.
				receivedAt: new Date(stored.receivedAt).toISOString(),
				receivedByUserId: stored.receivedByUserId,
				note: 'delivery note 4471',
				metadata: { dock: 'B' }
			} as never);

			expect(fixture.tables.goods_receipt[0]).toMatchObject({
				status: 'POSTED',
				note: 'delivery note 4471',
				metadata: { dock: 'B' }
			});
		});

		it('still corrects the number, the arrival and the receiver of a receipt that was reversed', async () => {
			const { fixture, receipt } = await postedReceipt();
			await fixture.service.reverse(receipt.id, 'wrong delivery');
			const corrected = { number: 'GR-4471', receivedAt: new Date('2026-01-01T00:00:00.000Z') };

			await fixture.service.update(receipt.id, corrected as never);

			expect(fixture.tables.goods_receipt[0]).toMatchObject(corrected);
		});

		it('names only a user of the caller’s tenant as the receiver of a reversed receipt', async () => {
			const { fixture, receipt } = await postedReceipt();
			await fixture.service.reverse(receipt.id, 'wrong delivery');
			const colleague = '00000000-0000-4000-8000-0000000000e1';
			const outsider = '00000000-0000-4000-8000-0000000000e2';
			const users = [
				{ id: colleague, tenantId: TENANT },
				{ id: outsider, tenantId: '00000000-0000-4000-8000-0000000000e9' }
			];
			jest.spyOn(fixture.service.typeOrmGoodsReceiptRepository.manager, 'count').mockImplementation(
				async (_entity: unknown, options: any) =>
					users.filter((user) => user.id === options.where.id && user.tenantId === options.where.tenantId).length
			);

			await expect(fixture.service.update(receipt.id, { receivedByUserId: outsider } as never)).rejects.toThrow(
				/GOODS_RECEIPT_RECEIVER_NOT_FOUND/
			);
			expect(fixture.tables.goods_receipt[0]).toMatchObject({ receivedByUserId: RECEIVER });

			await fixture.service.update(receipt.id, { receivedByUserId: colleague } as never);
			expect(fixture.tables.goods_receipt[0]).toMatchObject({ receivedByUserId: colleague });

			// Clearing the receiver names nobody.
			await fixture.service.update(receipt.id, { receivedByUserId: null } as never);
			expect(fixture.tables.goods_receipt[0]).toMatchObject({ receivedByUserId: null });
		});

		it('leaves reverse() free to cancel the receipt, writing the movement that takes the stock back', async () => {
			const { fixture, receipt } = await postedReceipt();

			await fixture.service.reverse(receipt.id, 'wrong delivery');

			expect(fixture.tables.goods_receipt[0]).toMatchObject({ status: 'CANCELED' });
			expect(fixture.movements).toHaveLength(2);
		});
	});

	describe('its line (item 23 (c))', () => {
		it('control: the generic update re-pointed a posted line at another variant while its movement stood', async () => {
			const { fixture, line } = await postedReceipt();

			await genericUpdate(fixture.receiptLineService, line.id, { variantId: SECOND_VARIANT });

			// The hole: the line names the second variant, while the movement it posted put the first on hand.
			expect(fixture.linesOf(line.receiptId)[0]).toMatchObject({ variantId: SECOND_VARIANT });
			expect(fixture.movements[0]).toMatchObject({ variantId: VARIANT });
		});

		it('refuses a change to the variant, and writes nothing', async () => {
			const { fixture, line } = await postedReceipt();
			const before = { ...line };

			await expect(
				fixture.receiptLineService.update(line.id, { variantId: SECOND_VARIANT } as never)
			).rejects.toMatchObject({
				status: 400,
				response: {
					code: 'GOODS_RECEIPT_LINE_IMMUTABLE',
					details: { goodsReceiptLineId: line.id, fields: ['variantId'] }
				}
			});

			expect(fixture.linesOf(line.receiptId)[0]).toEqual(before);
		});

		it.each([
			['warehouseBinId', '00000000-0000-4000-8000-00000000b1b1'],
			['batchNumber', 'LOT-9'],
			['expiresAt', new Date('2031-01-01T00:00:00.000Z')]
		])(
			'refuses a change to %s, which the reversal reads back (R2-12), and writes nothing',
			async (member, value) => {
				const { fixture, line } = await postedReceipt();
				const before = { ...line };

				await expect(
					fixture.receiptLineService.update(line.id, { [member]: value } as never)
				).rejects.toMatchObject({
					status: 400,
					response: {
						code: 'GOODS_RECEIPT_LINE_IMMUTABLE',
						details: { goodsReceiptLineId: line.id, fields: [member] }
					}
				});

				expect(fixture.linesOf(line.receiptId)[0]).toEqual(before);
			}
		);

		it('still annotates the line, and accepts the posted members restated as they are', async () => {
			const { fixture, line } = await postedReceipt();

			await fixture.receiptLineService.update(line.id, {
				variantId: VARIANT,
				warehouseBinId: line.warehouseBinId ?? null,
				batchNumber: line.batchNumber ?? null,
				expiresAt: line.expiresAt ?? null,
				note: 'two cartons dented'
			} as never);

			expect(fixture.linesOf(line.receiptId)[0]).toMatchObject({
				variantId: VARIANT,
				note: 'two cartons dented'
			});
		});
	});
});

/**
 * Entries and receipts that would pass an order line together (PR #10254 review: "Receipts can exceed
 * ordered quantities").
 *
 * The ceiling was checked per entry against the order line's counter as read before any write: two
 * entries of six against an order line of ten each passed, and so did two receipts of six in flight at
 * once. The counters were then read, added to and saved back as absolute values, so two receipts that
 * overlapped could also erase each other's increment. Each race runs on a storage that honours
 * `FOR UPDATE` (`postgres`) and on one that takes no row lock (`sqlite`).
 */
describe('GoodsReceiptService — what one delivery, or two at once, may bring to an order line', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	it('refuses two entries of one order line whose quantities together pass its ceiling, and writes nothing', async () => {
		const fixture = receiptFixture();

		await expect(
			fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [
					{ purchaseOrderLineId: ORDER_LINE, quantity: '6' },
					{ purchaseOrderLineId: ORDER_LINE, quantity: '6' }
				]
			})
		).rejects.toThrow(new RegExp(PurchasingCodes.RECEIPT_OVER_TOLERANCE));

		expect(fixture.tables.goods_receipt).toEqual([]);
		expect(fixture.tables.goods_receipt_line).toEqual([]);
		expect(fixture.movements).toEqual([]);
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '0', damagedQuantity: '0' });
	});

	it('records an order line split across entries within its ceiling, and counts every entry', async () => {
		// Two batches of one order line on one delivery note are two entries, and both are received.
		const fixture = receiptFixture();

		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [
				{ purchaseOrderLineId: ORDER_LINE, quantity: '4', batchNumber: 'A' },
				{ purchaseOrderLineId: ORDER_LINE, quantity: '5', batchNumber: 'B' }
			]
		});

		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '9.000000' });
		expect(fixture.linesOf(receipt.id)).toHaveLength(2);
		expect(fixture.movements.map((movement) => [movement.kind, movement.quantity, movement.batchNumber])).toEqual([
			[StockMovementKind.RECEIPT, '4.000000', 'A'],
			[StockMovementKind.RECEIPT, '5.000000', 'B']
		]);
		expect(receipt.outstandingQuantity).toBe('11.000000');
	});

	it.each(['postgres', 'sqlite'] as const)(
		'lets only one of two receipts racing past an order line through (%s)',
		async (dialect) => {
			const fixture = receiptFixture({ dialect });

			const outcomes = await Promise.allSettled([
				fixture.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6' }] }),
				fixture.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6' }] })
			]);
			const refusal = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;

			expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
			expect(String(refusal.reason?.message)).toContain(PurchasingCodes.RECEIPT_OVER_TOLERANCE);
			expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '6.000000' });
			expect(fixture.tables.goods_receipt).toHaveLength(1);
			expect(fixture.movements).toHaveLength(1);
		}
	);

	it.each(['postgres', 'sqlite'] as const)('counts both of two receipts racing within the ceiling (%s)', async (dialect) => {
		const fixture = receiptFixture({ dialect });

		await Promise.all([
			fixture.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }] }),
			fixture.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '5' }] })
		]);

		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '9.000000' });
		expect(fixture.movements).toHaveLength(2);
	});

	it('gives the claimed quantity back when the delivery cannot be recorded', async () => {
		const fixture = receiptFixture({ failMovement: true });

		await expect(
			fixture.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6' }] })
		).rejects.toThrow(/the ledger refused the movement/);

		expect(Number(fixture.orderLine(ORDER_LINE)?.receivedQuantity)).toBe(0);
		expect(Number(fixture.orderLine(ORDER_LINE)?.damagedQuantity)).toBe(0);
	});

	it('refuses a delivery with units to move and no ledger registered before writing any receipt', async () => {
		const fixture = receiptFixture({ withLedger: false });

		await expect(
			fixture.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '1' }] })
		).rejects.toThrow(/PURCHASING_INVENTORY_UNAVAILABLE/);

		expect(fixture.tables.goods_receipt).toEqual([]);
		expect(fixture.tables.goods_receipt_line).toEqual([]);
	});

	it.each(['postgres', 'sqlite'] as const)(
		'reverses a receipt once when two reversals of it race, writing its compensating movement once (%s)',
		async (dialect) => {
			const fixture = receiptFixture({ dialect });
			const receipt = await fixture.service.receive({
				purchaseOrderId: ORDER,
				lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }]
			});

			const outcomes = await Promise.allSettled([
				fixture.service.reverse(receipt.id, 'first'),
				fixture.service.reverse(receipt.id, 'second')
			]);

			// The one that lost the claim answers with the receipt the winner reversed.
			expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
			expect(fixture.movements.map((movement) => movement.kind)).toEqual([
				StockMovementKind.RECEIPT,
				StockMovementKind.WRITE_OFF
			]);
			expect(Number(fixture.orderLine(ORDER_LINE)?.receivedQuantity)).toBe(0);
			expect(fixture.tables.goods_receipt[0]).toMatchObject({ status: GoodsReceiptStatus.CANCELED, version: 2 });
		}
	);
});

/**
 * A process that stops part way through a receipt or a reversal, and the next one that retries it
 * (PR #10254 review: "Interrupted receipts stay half-finished").
 *
 * A receipt claimed its order lines' counters in a transaction of its own and then wrote the receipt,
 * its lines and its stock movements one after the other; a reversal saved `CANCELED` and then took the
 * stock back. Their `catch` blocks gave a claim back or handed a receipt back as `POSTED` — but only
 * for an error the running process caught. A process that stopped in between left quantities "received"
 * with no receipt, or a cancelled receipt whose stock was never taken back, and the retry then failed the
 * ceiling or returned at once without finishing. Each case stops the process at one step (every later
 * step fails too, so nothing is repaired on the way out), restarts it and retries, and asserts that the
 * retry completed the operation exactly once.
 */
describe('GoodsReceiptService — a receipt or a reversal interrupted half way, and retried', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	const delivery = { purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6', damagedQuantity: '1' }] };

	it.each([
		['the stock movement of the good units', 'movement:RECEIPT'],
		['the stock movement of the damaged units', 'movement:DAMAGE'],
		['stamping the movement on the receipt line', 'write:goods_receipt_line'],
		['the order status, after everything else', 'write:purchase_order']
	])('receives a delivery exactly once when the process stopped at %s', async (_step, crashAt) => {
		const fixture = receiptFixture({ crashAt });

		await expect(fixture.service.receive(delivery)).rejects.toThrow(/PROCESS_STOPPED/);

		fixture.restart();

		const retried = await fixture.service.receive(delivery);

		expect(fixture.tables.goods_receipt).toHaveLength(1);
		expect(fixture.tables.goods_receipt[0]).toMatchObject({ id: retried.id, status: GoodsReceiptStatus.POSTED });
		expect(fixture.liveLines()).toHaveLength(1);
		expect(fixture.movements.map((movement) => [movement.kind, movement.quantity])).toEqual([
			[StockMovementKind.RECEIPT, '6.000000'],
			[StockMovementKind.DAMAGE, '1.000000']
		]);
		expect(fixture.liveLines()[0].stockMovementId).toBeDefined();
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '6.000000', damagedQuantity: '1.000000' });
		expect(fixture.order()).toMatchObject({ status: PurchaseOrderStatus.PARTIALLY_RECEIVED });
	});

	it('receives a delivery exactly once when the process stopped at its put-away', async () => {
		const fixture = receiptFixture({ crashAt: 'put-away' });
		const binned = { purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6', warehouseBinId: 'bin-1' }] };

		await expect(fixture.service.receive(binned)).rejects.toThrow(/PROCESS_STOPPED/);

		fixture.restart();
		await fixture.service.receive(binned);

		expect(fixture.tables.goods_receipt).toHaveLength(1);
		expect(fixture.movements.map((movement) => movement.kind)).toEqual([StockMovementKind.RECEIPT]);
		expect(fixture.putAways).toEqual([expect.objectContaining({ binId: 'bin-1', quantity: '6.000000', referenceType: 'GOODS_RECEIPT' })]);
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '6.000000' });
	});

	it('adds a further line exactly once when the process stopped at its stock movement', async () => {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }] });
		const stopping = receiptFixture({
			crashAt: 'movement:RECEIPT',
			receipts: fixture.tables.goods_receipt.map((row) => ({ ...row })),
			receiptLines: fixture.tables.goods_receipt_line.map((row) => ({ ...row })),
			lines: fixture.tables.purchase_order_line.map((row) => ({ ...row })),
			orders: fixture.tables.purchase_order.map((row) => ({ ...row }))
		});

		await expect(stopping.service.recordLine(receipt.id, { purchaseOrderLineId: ORDER_LINE, quantity: '3' })).rejects.toThrow(
			/PROCESS_STOPPED/
		);

		stopping.restart();
		await stopping.service.recordLine(receipt.id, { purchaseOrderLineId: ORDER_LINE, quantity: '3' });

		expect(stopping.linesOf(receipt.id)).toHaveLength(2);
		expect(stopping.movements.map((movement) => [movement.kind, movement.quantity])).toEqual([
			[StockMovementKind.RECEIPT, '3.000000']
		]);
		expect(stopping.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '7.000000' });
	});

	it.each([
		['the compensating stock movement', 'movement:WRITE_OFF'],
		['the order line counters', 'write:purchase_order_line'],
		['the order status', 'write:purchase_order']
	])('reverses a receipt exactly once when the process stopped at %s', async (_step, crashAt) => {
		const posting = receiptFixture();
		const receipt = await posting.service.receive({ purchaseOrderId: ORDER, lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '4' }] });
		const fixture = receiptFixture({
			crashAt,
			receipts: posting.tables.goods_receipt.map((row) => ({ ...row })),
			receiptLines: posting.tables.goods_receipt_line.map((row) => ({ ...row })),
			lines: posting.tables.purchase_order_line.map((row) => ({ ...row })),
			orders: posting.tables.purchase_order.map((row) => ({ ...row })),
			ledger: { movements: posting.movements.map((row) => ({ ...row })), putAways: posting.putAways.map((row) => ({ ...row })) }
		});
		const writeOffs = () => fixture.movements.filter((movement) => movement.kind === StockMovementKind.WRITE_OFF);

		await expect(fixture.service.reverse(receipt.id, 'wrong delivery')).rejects.toThrow(/PROCESS_STOPPED/);

		// Nothing of the stopped reversal stands: the receipt is still posted, and so reversible.
		expect(fixture.tables.goods_receipt[0].status).toBe(GoodsReceiptStatus.POSTED);

		fixture.restart();

		const reversed = await fixture.service.reverse(receipt.id, 'wrong delivery');

		expect(reversed).toMatchObject({ status: GoodsReceiptStatus.CANCELED, version: 2 });
		expect(writeOffs().map((movement) => [movement.kind, movement.quantity])).toEqual([
			[StockMovementKind.WRITE_OFF, '-4.000000']
		]);
		expect(Number(fixture.orderLine(ORDER_LINE)?.receivedQuantity)).toBe(0);
		expect(fixture.order()).toMatchObject({ status: PurchaseOrderStatus.SENT });
		expect(fixture.level(VARIANT)).toBe(0);

		// And a second retry finds it done.
		await fixture.service.reverse(receipt.id, 'wrong delivery');

		expect(writeOffs()).toHaveLength(1);
	});
});

/**
 * Where a reversal takes the units from (PR #10254 review: "Canceled goods remain in bins").
 *
 * A receipt line that names a bin has its units put away into it in the receipt's own transaction, and
 * the reversal wrote its `WRITE_OFF` with no bin: cancelling six units put into a bin took the location
 * to zero while the bin still reported six (and the unaddressed position minus six). The reversal now
 * takes the units out of the position the receipt put them in. Units that moved on since are not
 * written off from somewhere else: the reversal is refused, whole, with `RECEIPT_STOCK_MOVED`. Damaged
 * units are an event that never entered the level or any bin.
 */
describe('GoodsReceiptService — the position a reversal takes the units from', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(RECEIVER);
	});

	afterEach(() => jest.restoreAllMocks());

	it('takes the units of a binned line back out of its bin, leaving every position and the level at nothing', async () => {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6', warehouseBinId: 'bin-1' }]
		});

		expect(fixture.position(VARIANT, 'bin-1')).toBe(6);
		expect(fixture.position(VARIANT)).toBe(0);

		await fixture.service.reverse(receipt.id, 'wrong delivery');

		expect(fixture.movements.find((movement) => movement.kind === StockMovementKind.WRITE_OFF)).toMatchObject({
			binId: 'bin-1',
			quantity: '-6.000000'
		});
		expect(fixture.position(VARIANT, 'bin-1')).toBe(0);
		expect(fixture.position(VARIANT)).toBe(0);
		expect(fixture.level(VARIANT)).toBe(0);
	});

	it('takes the units of an unbinned line back out of the receiving area', async () => {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6' }]
		});

		await fixture.service.reverse(receipt.id);

		const writeOff = fixture.movements.find((movement) => movement.kind === StockMovementKind.WRITE_OFF);

		expect(writeOff?.binId).toBeUndefined();
		expect(fixture.position(VARIANT)).toBe(0);
		expect(fixture.level(VARIANT)).toBe(0);
	});

	it('handles a receipt with a binned and an unbinned line, each from its own position', async () => {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [
				{ purchaseOrderLineId: ORDER_LINE, quantity: '4', warehouseBinId: 'bin-1' },
				{ purchaseOrderLineId: SECOND_ORDER_LINE, quantity: '3' }
			]
		});

		await fixture.service.reverse(receipt.id);

		expect(fixture.position(VARIANT, 'bin-1')).toBe(0);
		expect(fixture.position(VARIANT)).toBe(0);
		expect(fixture.position(SECOND_VARIANT)).toBe(0);
		expect(fixture.level(VARIANT)).toBe(0);
		expect(fixture.level(SECOND_VARIANT)).toBe(0);
	});

	it('records damaged units as an event that never enters the level, and a reversal leaves them out of it', async () => {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6', damagedQuantity: '2', warehouseBinId: 'bin-1' }]
		});

		expect(fixture.movements.find((movement) => movement.kind === StockMovementKind.DAMAGE)).toMatchObject({
			quantity: '2.000000',
			eventOnly: true
		});
		expect(fixture.level(VARIANT)).toBe(6);

		await fixture.service.reverse(receipt.id);

		expect(fixture.level(VARIANT)).toBe(0);
		expect(fixture.position(VARIANT, 'bin-1')).toBe(0);
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '0.000000', damagedQuantity: '0.000000' });
	});

	it('refuses to reverse a receipt part of whose bin was moved elsewhere since, and writes nothing', async () => {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6', warehouseBinId: 'bin-1' }]
		});

		// The warehouse moved four of the six to another bin.
		fixture.relocate({ variantId: VARIANT, fromBinId: 'bin-1', toBinId: 'bin-2', quantity: '4.000000' });

		const refusal = await fixture.service.reverse(receipt.id).catch((thrown) => thrown);

		expect(String(refusal?.message)).toContain('RECEIPT_STOCK_MOVED');
		expect(refusal.getResponse()).toMatchObject({
			code: 'RECEIPT_STOCK_MOVED',
			details: { binId: 'bin-1', held: '2.000000', required: '6.000000' }
		});
		expect(fixture.tables.goods_receipt[0].status).toBe(GoodsReceiptStatus.POSTED);
		expect(fixture.movements.map((movement) => movement.kind)).toEqual([StockMovementKind.RECEIPT]);
		expect(fixture.position(VARIANT, 'bin-1')).toBe(2);
		expect(fixture.position(VARIANT, 'bin-2')).toBe(4);
		expect(fixture.orderLine(ORDER_LINE)).toMatchObject({ receivedQuantity: '6.000000' });
	});

	it('refuses to reverse an unbinned receipt whose units were put away into a bin since', async () => {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6' }]
		});

		fixture.relocate({ variantId: VARIANT, toBinId: 'bin-3', quantity: '6.000000' });

		await expect(fixture.service.reverse(receipt.id)).rejects.toThrow(/RECEIPT_STOCK_MOVED/);

		expect(fixture.tables.goods_receipt[0].status).toBe(GoodsReceiptStatus.POSTED);
		expect(fixture.position(VARIANT, 'bin-3')).toBe(6);
		expect(fixture.position(VARIANT)).toBe(0);
	});

	it('reverses once the moved units are back where the receipt put them', async () => {
		const fixture = receiptFixture();
		const receipt = await fixture.service.receive({
			purchaseOrderId: ORDER,
			lines: [{ purchaseOrderLineId: ORDER_LINE, quantity: '6', warehouseBinId: 'bin-1' }]
		});

		fixture.relocate({ variantId: VARIANT, fromBinId: 'bin-1', toBinId: 'bin-2', quantity: '4.000000' });
		await expect(fixture.service.reverse(receipt.id)).rejects.toThrow(/RECEIPT_STOCK_MOVED/);

		fixture.relocate({ variantId: VARIANT, fromBinId: 'bin-2', toBinId: 'bin-1', quantity: '4.000000' });
		await fixture.service.reverse(receipt.id);

		expect(fixture.position(VARIANT, 'bin-1')).toBe(0);
		expect(fixture.position(VARIANT, 'bin-2')).toBe(0);
		expect(fixture.level(VARIANT)).toBe(0);
	});
});
