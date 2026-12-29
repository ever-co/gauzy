/**
 * Three module boundaries are doubled here, for the same reason and in the same way.
 *
 * `@gauzy/core` boots the whole application graph from its barrel, and `@gauzy/plugin-cart`'s barrel
 * re-exports the cart plugin class, which imports the catalogue plugin, which imports the rest of the
 * marketplace — so reading one totals function would otherwise load every package on the platform.
 * Both seams are therefore doubled at the module boundary, exactly as the docs package's service
 * specs do, and **the services under test are the real ones**, including the totals writer the change
 * path ends in.
 */
jest.mock('@gauzy/plugin-cart', () => ({
	TotalsCalculator: jest.requireActual('@gauzy/plugin-cart/src/lib/totals/totals-calculator').TotalsCalculator
}));

/**
 * The scheduler is doubled at the module boundary, and the double **records what it was applied to**.
 *
 * A scheduled entry is `@ScheduledJob(...)` on a method, so the facts a suite has to be able to assert
 * about it are which method the decorator landed on and the schedule it was applied with — and a no-op
 * double would assert neither, leaving the window and the cadence as facts nothing in this repository
 * reads. The ledger the factory keeps is reached from a test body through `jest.requireMock`, which is
 * the one way to a factory's own scope.
 */
jest.mock('@gauzy/scheduler', () => {
	const scheduled: Array<{ key: string; options: Record<string, any> }> = [];
	const decorator = (options: Record<string, any>) => (_target: unknown, key: string, descriptor: unknown) => {
		scheduled.push({ key, options });

		return descriptor;
	};

	return { __scheduled: scheduled, ScheduledJob: decorator };
});

jest.mock('@gauzy/core', () => {
	const { NotFoundException } = require('@nestjs/common');

	/** A no-op decorator factory: the entities are declared but never mapped onto a database here. */
	const decorator = () => () => undefined;

	class BaseEntity {}

	class CrudService {
		constructor(
			protected readonly typeOrmRepository: any,
			protected readonly mikroOrmRepository?: any
		) {}

		get ormType(): string {
			return 'typeorm';
		}

		async update(id: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(id, partial);
		}
	}

	class TenantAwareCrudService extends CrudService {
		async findAll(options: any = {}): Promise<any> {
			const [items, total] = await this.typeOrmRepository.findAndCount(options);

			return { items, total };
		}

		async find(options: any = {}): Promise<any> {
			return this.typeOrmRepository.find(options);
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

		async findOneByWhereOptions(where: any): Promise<any> {
			const record = await this.typeOrmRepository.findOneBy(where);

			if (!record) {
				throw new NotFoundException('The requested record was not found');
			}

			return record;
		}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(id: any, partial: any): Promise<any> {
			if (typeof id === 'string') {
				await this.findOneByIdString(id);
			} else if (id && typeof id === 'object' && !('version' in id)) {
				// The base service reads a criteria object before writing with it, except when the criteria
				// names a version: that column is the write's precondition and the statement evaluates it,
				// which is what makes a write that lost a race a conflict rather than a missing record.
				await this.findOneByWhereOptions(id);
			}

			return this.typeOrmRepository.update(id, partial);
		}

		async delete(criteria: any): Promise<any> {
			return this.typeOrmRepository.delete(criteria);
		}
	}

	return {
		// The statement helpers are pure and dialect-driven; loading the real module here would pull
		// `@gauzy/config` and the request context into a suite that doubles the barrel on purpose.
		quoteIdentifier: (identifier: string) => `"${identifier}"`,
		prepareSQLQuery: (query: string) => query,
		...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
		CrudService,
		TenantAwareCrudService,
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		TenantOrganizationBaseDTO: class {},
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMOneToMany: decorator,
		MultiORMManyToOne: decorator,
		JsonColumn: decorator,
		Idempotent: decorator,
		Versioned: decorator,
		VersionedColumn: decorator,
		commitVersionedUpdate: jest.requireActual('@gauzy/core/src/lib/concurrency/versioned-write')
			.commitVersionedUpdate,
		versionExpectationOf: jest.requireActual('@gauzy/core/src/lib/concurrency/versioned-write')
			.versionExpectationOf,
		// The comparison a service makes before it writes a child row, and the refusal it raises, are the
		// kernel's own: a doubled comparison would agree with the service by construction, and what this
		// suite asserts is that a stale expectation is refused before an action is applied.
		matchesExpectation: jest.requireActual('@gauzy/core/src/lib/concurrency/version.util').matchesExpectation,
		parseEntityVersion: jest.requireActual('@gauzy/core/src/lib/concurrency/version.util').parseEntityVersion,
		ApiException: jest.requireActual('@gauzy/core/src/lib/core/errors/api-exception').ApiException,
		ApiErrorCode: jest.requireActual('@gauzy/core/src/lib/core/errors/api-error-codes').ApiErrorCode,
		ColumnNumericTransformerPipe: class {
			to(value: unknown) {
				return value;
			}
			from(value: unknown) {
				return value;
			}
		},
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		RequestContext: {
			currentUser: () => null,
			currentUserId: () => null,
			currentTenantId: () => null,
			currentOrganizationId: () => null,
			currentEmployeeId: () => null,
			hasPermission: () => false
		},
		AdjustmentService: class {},
		TaxLineService: class {},
		SequenceService: class {},
		// The ORM a row about an order is written through when no request is behind the write. The value
		// the doubled CRUD service answers (`typeorm`) is the one the real enum names.
		MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
		// Added when the change service began reading the order through the configured ORM: the double has to
		// carry the probe, or the code under test calls nothing. `order-change.line-counters.spec.ts` drives
		// the MikroORM answer; this suite is the TypeORM one.
		// Whose row an action names is pinned in order-plain-references.db.spec.ts, against a database.
		assertPlainReferencesNotForeign: async () => undefined,
		getORMType: () => 'typeorm'
		// Added when core grew this export: the double has to carry it, or the code under
		// test calls nothing and the suite fails for a reason that is not its own.
	};
});

import { Logger, NotFoundException } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';
import { FindOperator, In, IsNull, LessThanOrEqual, MoreThan } from 'typeorm';
import {
	AddressType,
	FulfillmentStatus,
	OrderChangeActionType,
	OrderChangeStatus,
	OrderChangeType,
	OrderPaymentStatus,
	OrderStatus,
	OrderTransactionType
} from '@gauzy/contracts';
import { OrderAddressService } from '../order-address/order-address.service';
import { OrderChangeActionService } from '../order-change-action/order-change-action.service';
import { OrderCreditLineService } from '../order-credit-line/order-credit-line.service';
import { OrderHistoryService } from '../order-history/order-history.service';
import { OrderLineService } from '../order-line/order-line.service';
import { OrderShippingMethodService } from '../order-shipping-method/order-shipping-method.service';
import { OrderSummaryService } from '../order-summary/order-summary.service';
import { OrderTotalsService } from '../order-totals/order-totals.service';
import { OrderTransactionService } from '../order-transaction/order-transaction.service';
import { OrderChangeService } from './order-change.service';
import {
	ORDER_CHANGE_STALENESS_SCHEDULE,
	OrderChangeStalenessScheduler
} from './order-change-staleness.scheduler';
import { ORDER_CHANGE_STALE_HOURS } from '../order.types';

/**
 * Post-placement modifications of an order.
 *
 * Every change to a placed order — a line, a price, a quantity, an address, a delivery choice, a
 * credit — is one `order_change` with ordered actions, and the properties the domain requires of that
 * are the ones this suite pins:
 *
 * - **exclusivity**: at most one change per order holds the slot, and a second one is refused with
 *   the id of the one in flight rather than being quietly queued (doc 10 §6.4);
 * - **the money moves by the documented amount**: confirming an `ITEM_ADD`, an `ITEM_UPDATE`, a
 *   `SHIPPING_ADD` or a `SHIPPING_UPDATE` moves the order's `grandTotal` by exactly the delta the
 *   action describes, through the real totals chain (doc 10 §6.3);
 * - **the record is written**: every action ends `applied` with the instant it was applied, the
 *   change's `priceChange` is the signed sum of its actions, and the order's timeline carries the
 *   request and the confirmation (doc 10 §6.6);
 * - **a change that cannot be applied leaves the order alone**: a refusal inside the action loop
 *   stops before the status write and before the recomputation;
 * - **an action this package does not own is refused, not skipped**, because silently ignoring it
 *   would let an operator believe a shipment had been created.
 *
 * One case pins the credit arithmetic: a credit reduces what the customer owes **exactly once**, which
 * is what the sign of its ledger row decides (doc 07 §6.1 steps 11–14, doc 10 §8.6).
 */

/** The tables these packages own, as plain arrays. */
type TableName =
	| 'order'
	| 'order_line'
	| 'order_shipping_method'
	| 'order_address'
	| 'order_credit_line'
	| 'order_transaction'
	| 'order_history'
	| 'order_summary'
	| 'order_change'
	| 'order_change_action';

const TABLES: TableName[] = [
	'order',
	'order_line',
	'order_shipping_method',
	'order_address',
	'order_credit_line',
	'order_transaction',
	'order_history',
	'order_summary',
	'order_change',
	'order_change_action'
];

/** The relation of a table, the table it points at and the foreign key that joins them. */
const RELATIONS: Record<string, Record<string, { table: TableName; foreignKey: string }>> = {
	order_change: { actions: { table: 'order_change_action', foreignKey: 'changeId' } },
	order: {
		lines: { table: 'order_line', foreignKey: 'orderId' },
		shippingMethods: { table: 'order_shipping_method', foreignKey: 'orderId' },
		addresses: { table: 'order_address', foreignKey: 'orderId' },
		creditLines: { table: 'order_credit_line', foreignKey: 'orderId' },
		transactions: { table: 'order_transaction', foreignKey: 'orderId' }
	}
};

/**
 * Whether a stored value satisfies one criterion of a `where`, operators included.
 *
 * @param value The column as the row holds it.
 * @param expected The criterion, a value or a TypeORM operator.
 */
function satisfies(value: any, expected: any): boolean {
	if (expected instanceof FindOperator) {
		const operand: any = expected.value;

		switch (expected.type) {
			case 'in':
				return (operand as unknown[]).some((member) => String(member) === String(value));
			case 'moreThan':
				return value !== undefined && value !== null && value > operand;
			case 'lessThanOrEqual':
				return value !== undefined && value !== null && value <= operand;
			case 'isNull':
				return value === undefined || value === null;
			default:
				throw new Error(`The double does not evaluate the ${expected.type} operator.`);
		}
	}

	return expected === undefined || String(value ?? '') === String(expected);
}

/**
 * An in-memory stand-in for one table's TypeORM repository.
 *
 * @param tables The whole datastore, so a relation can be joined.
 * @param tableName The table this repository writes.
 */
function repository(tables: Record<string, any[]>, tableName: TableName) {
	let sequence = 0;
	const rows = () => tables[tableName];
	/**
	 * Whether a row satisfies a `where`: an array is its arms, OR-ed, and a criterion may be a TypeORM
	 * operator. The staleness sweep states its predicate as operators (`In`, `LessThanOrEqual`,
	 * `IsNull`, `MoreThan`) in two arms, so a double that compared them as plain values would match no
	 * row, and the sweep's own predicate would be untested.
	 */
	const matches = (row: any, where: any): boolean =>
		(Array.isArray(where) ? where : [where ?? {}]).some((arm: any) =>
			Object.entries(arm ?? {}).every(([field, expected]) => satisfies(row[field], expected))
		);
	/** A read's `order` and `take`, applied as the database applies them. */
	const window = (found: any[], options: any) => {
		let ordered = found;

		for (const [column, direction] of Object.entries(options.order ?? {}).reverse()) {
			const sign = String(direction).toUpperCase() === 'DESC' ? -1 : 1;

			ordered = [...ordered].sort((left, right) =>
				left[column] > right[column] ? sign : left[column] < right[column] ? -sign : 0
			);
		}

		return options.take ? ordered.slice(0, options.take) : ordered;
	};
	const attach = (row: any, relations?: string[]) => {
		const resolved: any = { ...row };

		for (const relation of relations ?? []) {
			const link = RELATIONS[tableName]?.[relation];

			if (link) {
				resolved[relation] = tables[link.table].filter((child) => child[link.foreignKey] === row.id);
			}
		}

		return resolved;
	};

	return {
		rows,
		metadata: { tableName, hasColumnWithPropertyPath: () => false },
		find: async (options: any = {}) =>
			window(
				rows().filter((row) => matches(row, options.where)),
				options
			).map((row) => attach(row, options.relations)),
		findOne: async (options: any = {}) => {
			const row = rows().find((candidate) => matches(candidate, options.where));

			return row ? attach(row, options.relations) : null;
		},
		findOneBy: async (where: any) => rows().find((candidate) => matches(candidate, where)) ?? null,
		findAndCount: async (options: any = {}) => {
			const items = rows()
				.filter((row) => matches(row, options.where))
				.map((row) => attach(row, options.relations));

			return [items, items.length];
		},
		count: async () => rows().length,
		create: (partial: any) => ({ ...partial }),
		save: async (entity: any) => {
			if (entity.id) {
				const index = rows().findIndex((row) => row.id === entity.id);

				if (index >= 0) {
					rows()[index] = { ...rows()[index], ...entity };

					return rows()[index];
				}
			}

			// Generated ids carry an infix, so one can never collide with an id a fixture seeded.
			const created = { id: `${tableName}-new-${++sequence}`, ...entity };

			rows().push(created);

			return created;
		},
		update: async (criteria: any, partial: any) => {
			const index = rows().findIndex((row) =>
				matches(row, typeof criteria === 'string' ? { id: criteria } : criteria)
			);

			if (index >= 0) {
				Object.assign(rows()[index], partial);
			}

			return { affected: index >= 0 ? 1 : 0 };
		},
		delete: async (criteria: any) => {
			const id = typeof criteria === 'string' ? criteria : criteria?.id;
			const index = rows().findIndex((row) => row.id === id);

			if (index >= 0) {
				rows().splice(index, 1);
			}

			return { affected: index >= 0 ? 1 : 0 };
		}
	};
}

/** One line of an order, with every counter the totals writer sums. */
const line = (id: string, overrides: Record<string, unknown> = {}) => ({
	id,
	orderId: 'order-1',
	title: `Line ${id}`,
	quantity: 1,
	unitPrice: 0,
	originalUnitPrice: 0,
	isTaxInclusive: false,
	isDiscountable: true,
	requiresShipping: true,
	fulfilledQuantity: 0,
	shippedQuantity: 0,
	deliveredQuantity: 0,
	returnRequestedQuantity: 0,
	returnReceivedQuantity: 0,
	returnDismissedQuantity: 0,
	writtenOffQuantity: 0,
	...overrides
});

/**
 * Builds the change service over the real line, shipping, address, credit, transaction, history,
 * summary and totals services, all of them wired to one in-memory datastore.
 *
 * The core `adjustment` and `tax_line` ledgers belong to the promotion and tax packages, so they are
 * the only doubles: `findByOwner(ownerType, ownerId)` and nothing else.
 *
 * @param seeds The rows the order starts with; `orders` seeds further orders beside `order-1`, and
 * `unitOfWork` is the persistence context the module would inject into the change service.
 */
function orderFixture(
	seeds: {
		lines?: any[];
		shippingMethods?: any[];
		order?: Record<string, unknown>;
		orders?: Array<Record<string, unknown>>;
		unitOfWork?: unknown;
	} = {}
) {
	const tables: Record<string, any[]> = {};
	for (const table of TABLES) {
		tables[table] = [];
	}

	tables.order.push({
		id: 'order-1',
		channelId: 'channel-1',
		currency: 'USD',
		currencyDecimals: 2,
		status: OrderStatus.CONFIRMED,
		paymentStatus: OrderPaymentStatus.NOT_PAID,
		fulfillmentStatus: FulfillmentStatus.NOT_FULFILLED,
		version: 1,
		...seeds.order
	});
	for (const order of seeds.orders ?? []) {
		tables.order.push({ ...tables.order[0], ...order });
	}
	tables.order_line.push(...(seeds.lines ?? []));
	tables.order_shipping_method.push(...(seeds.shippingMethods ?? []));

	const adjustments: any[] = [];
	const taxLines: any[] = [];
	const ledger = (rows: any[]) => ({
		findByOwner: async (ownerType: string, ownerId: string) =>
			rows.filter((row) => row.ownerType === ownerType && row.ownerId === ownerId)
	});
	const repo = (table: TableName) => repository(tables, table);
	const typeOrmOrderRepository = repo('order');
	// The order aggregate's version-predicated write resolves the service that owns the row by token,
	// so the fixture offers the totals writer the same two calls the real order service offers it.
	const orderWriter = {
		update: async (criteria: any, partial: any) => typeOrmOrderRepository.update(criteria, partial),
		findOneByIdString: async (id: any) => typeOrmOrderRepository.findOne({ where: { id } })
	};

	const totalsService = new OrderTotalsService(
		typeOrmOrderRepository as never,
		new OrderLineService(repo('order_line') as never, {} as never, {} as never) as never,
		new OrderShippingMethodService(repo('order_shipping_method') as never, {} as never) as never,
		new OrderCreditLineService(repo('order_credit_line') as never, {} as never) as never,
		new OrderTransactionService(repo('order_transaction') as never, {} as never) as never,
		new OrderSummaryService(repo('order_summary') as never, {} as never) as never,
		ledger(adjustments) as never,
		ledger(taxLines) as never,
		// The outbox every recomputation announces itself into. Stubbed rather than omitted: the
		// constructor gained it when the order lifecycle started announcing its moves, and a double
		// that stops matching the constructor is a suite that fails to compile.
		{ append: jest.fn() } as never,
		{ get: () => orderWriter } as never
	);
	/**
	 * The writer of the counters `ITEM_RETURN`, `DISMISS_ITEM_RETURN` and `WRITE_OFF_ITEM` move.
	 *
	 * The real one is a relative SQL statement (`OrderLineFulfillmentService`), and this datastore is plain
	 * arrays, so the double restates what that statement does and nothing more: the delta is added to what the
	 * row holds at the moment of the write, on the digits, only on a line of the named order, and refused
	 * below zero. The statement itself — its spelling, its scope and the concurrent move it must not lose —
	 * is what `order-change.line-counters.spec.ts` drives against a real store.
	 */
	const { addDecimalStrings } = jest.requireActual('@gauzy/core/src/lib/money/decimal');
	const counterMove =
		(column: string, belowZero: string) =>
		async (orderId: string, moves: Array<{ orderLineId: string; quantityDelta: string }>) => {
			for (const move of moves) {
				const row = tables.order_line.find(
					(candidate) => candidate.id === move.orderLineId && candidate.orderId === orderId
				);

				if (!row) {
					throw new NotFoundException(
						`ORDER_LINE_NOT_FOUND: order ${orderId} has no line ${move.orderLineId}.`
					);
				}

				const moved: string = addDecimalStrings(String(row[column] ?? 0), move.quantityDelta);

				if (moved.startsWith('-')) {
					throw new Error(`${belowZero}: the move would take the counter below zero.`);
				}

				row[column] = Number(moved);
			}
		};
	const lineCounters = {
		recordReturnRequest: counterMove('returnRequestedQuantity', 'ORDER_LINE_RETURN_REQUEST_BELOW_ZERO'),
		recordReturnDismissal: counterMove('returnDismissedQuantity', 'ORDER_LINE_RETURN_DISMISSAL_BELOW_ZERO'),
		recordWriteOff: counterMove('writtenOffQuantity', 'ORDER_LINE_WRITE_OFF_BELOW_ZERO')
	};
	const service = new OrderChangeService(
		repo('order_change') as never,
		{} as never,
		typeOrmOrderRepository as never,
		new OrderChangeActionService(repo('order_change_action') as never, {} as never),
		new OrderLineService(repo('order_line') as never, {} as never, {} as never),
		new OrderShippingMethodService(repo('order_shipping_method') as never, {} as never),
		new OrderAddressService(repo('order_address') as never, {} as never),
		new OrderCreditLineService(repo('order_credit_line') as never, {} as never),
		new OrderTransactionService(repo('order_transaction') as never, {} as never),
		new OrderHistoryService(repo('order_history') as never, {} as never),
		totalsService,
		lineCounters as never,
		// The MikroORM order repository, which this suite's TypeORM configuration never reads.
		{} as never,
		seeds.unitOfWork as never
	);

	return { service, totalsService, tables, adjustments, taxLines, order: tables.order[0] };
}

/** The timeline of the fixture order. */
const timelineOf = (fixture: ReturnType<typeof orderFixture>) =>
	fixture.tables.order_history.map((entry: any) => entry.action);

describe('OrderChangeService — the money a change moves (doc 10 §6.3, §6.6)', () => {
	it('adds a line and moves the grand total by exactly what the action describes', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');
		expect(fixture.order.grandTotal).toBe(20);

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ITEM_ADD,
					amount: 20,
					details: { title: 'An extra unit', quantity: 2, unitPrice: 10 }
				}
			]
		} as never);

		const applied = await fixture.service.confirm(change.id);

		expect(fixture.tables.order_line).toHaveLength(2);
		// `+ round(unitPrice * quantity)`: 20 + 20.
		expect(fixture.order.itemSubtotal).toBe(40);
		expect(fixture.order.grandTotal).toBe(40);
		// The change records the delta it applied, so an operator reads it without replaying actions.
		expect(applied.change.priceChange).toBe(20);
		expect(applied.change.status).toBe(OrderChangeStatus.APPLIED);
	});

	it('changes a line quantity and re-prices the order from the new quantity', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ITEM_UPDATE,
					referenceId: 'L1',
					amount: 40,
					details: { orderLineId: 'L1', quantity: 3 }
				}
			]
		} as never);

		await fixture.service.confirm(change.id);

		// The unit price is not touched: an edit changes what was asked for, not what it costs.
		expect(fixture.tables.order_line[0]).toMatchObject({ quantity: 3, unitPrice: 20 });
		expect(fixture.order.grandTotal).toBe(60);
	});

	it('adds and then re-prices a delivery choice', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const added = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.SHIPPING_ADD, details: { name: 'Flat', amount: 5 } }]
		} as never);

		await fixture.service.confirm(added.id);
		expect(fixture.order.shippingSubtotal).toBe(5);
		expect(fixture.order.grandTotal).toBe(25);

		const methodId = fixture.tables.order_shipping_method[0].id;
		const repriced = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.SHIPPING_UPDATE,
					referenceId: methodId,
					details: { orderShippingMethodId: methodId, amount: 8 }
				}
			]
		} as never);

		await fixture.service.confirm(repriced.id);

		expect(fixture.tables.order_shipping_method).toHaveLength(1);
		expect(fixture.order.shippingSubtotal).toBe(8);
		expect(fixture.order.grandTotal).toBe(28);
	});

	it('removes a delivery choice and takes its amount off the total', async () => {
		const fixture = orderFixture({
			lines: [line('L1', { quantity: 1, unitPrice: 20 })],
			shippingMethods: [{ id: 'S1', orderId: 'order-1', name: 'Flat', amount: 5, isTaxInclusive: false }]
		});

		await fixture.totalsService.recompute('order-1', 'PLACED');
		expect(fixture.order.grandTotal).toBe(25);

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.SHIPPING_REMOVE,
					referenceId: 'S1',
					details: { orderShippingMethodId: 'S1' }
				}
			]
		} as never);

		await fixture.service.confirm(change.id);

		expect(fixture.tables.order_shipping_method).toHaveLength(0);
		expect(fixture.order.shippingSubtotal).toBe(0);
		expect(fixture.order.grandTotal).toBe(20);
	});

	it('returns a line that a change created, leaving the total where it started', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const added = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{ action: OrderChangeActionType.ITEM_ADD, details: { title: 'Extra', quantity: 1, unitPrice: 5 } }
			]
		} as never);

		await fixture.service.confirm(added.id);
		expect(fixture.order.grandTotal).toBe(25);

		const createdLineId = fixture.tables.order_line[1].id;
		const removed = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ITEM_REMOVE,
					referenceId: createdLineId,
					details: { orderLineId: createdLineId }
				}
			]
		} as never);

		await fixture.service.confirm(removed.id);

		expect(fixture.tables.order_line).toHaveLength(1);
		expect(fixture.order.grandTotal).toBe(20);
	});

	it('refuses to remove a line that has been fulfilled', async () => {
		const fixture = orderFixture({
			lines: [line('L1', { quantity: 3, unitPrice: 20, fulfilledQuantity: 1 })]
		});

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ITEM_REMOVE,
					referenceId: 'L1',
					details: { orderLineId: 'L1' }
				}
			]
		} as never);

		await expect(fixture.service.confirm(change.id)).rejects.toMatchObject({
			response: {
				code: 'ORDER_CHANGE_NOT_APPLICABLE',
				details: { orderLineId: 'L1', fulfilledQuantity: 1 }
			}
		});

		// A change that cannot be applied leaves the order alone: the line is still there, the change
		// is still pending, and nothing was recomputed on the strength of an action that never ran.
		expect(fixture.tables.order_line).toHaveLength(1);
		expect((await fixture.service.findOneByIdString(change.id)).status).toBe(OrderChangeStatus.PENDING);
		expect(fixture.order.grandTotal).toBe(60);
	});

	/**
	 * R3-14: `ITEM_REMOVE` refused a fulfilled line, but `ITEM_UPDATE` wrote any quantity - a line of 5, fully shipped
	 * and invoiced, could be confirmed down to 2: the order was billed for 2 of the 5 units that left and still
	 * reported `FULFILLED`. The floor is what has moved against the line: shipped, invoiced less credited, and asked
	 * back by a return.
	 */
	it.each([
		['shipped', { fulfilledQuantity: 4 }, 4],
		['invoiced and not credited', { invoicedQuantity: 5, creditedQuantity: 2 }, 3],
		['asked back by a return', { returnRequestedQuantity: 3 }, 3]
	])('refuses to lower a quantity below what was %s', async (_what, counters, minimum) => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 5, unitPrice: 20, ...counters })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ITEM_UPDATE,
					referenceId: 'L1',
					details: { orderLineId: 'L1', quantity: (minimum as number) - 1 }
				}
			]
		} as never);

		await expect(fixture.service.confirm(change.id)).rejects.toMatchObject({
			response: { code: 'ORDER_CHANGE_NOT_APPLICABLE', details: { orderLineId: 'L1', minimumQuantity: String(minimum) } }
		});
		expect(Number(fixture.tables.order_line[0].quantity)).toBe(5);
		expect(fixture.order.grandTotal).toBe(100);
	});

	it('refuses a change whose later ITEM_UPDATE is below the floor before applying any of its actions (Greptile)', async () => {
		// The actions are applied one by one; the refusal used to come after an earlier ITEM_ADD had already written its
		// line to the placed order, with no re-derivation.
		const fixture = orderFixture({ lines: [line('L1', { quantity: 5, unitPrice: 20, fulfilledQuantity: 4 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{ action: OrderChangeActionType.ITEM_ADD, details: { title: 'Extra', quantity: 1, unitPrice: 10 } },
				{ action: OrderChangeActionType.ITEM_UPDATE, referenceId: 'L1', details: { orderLineId: 'L1', quantity: 2 } }
			]
		} as never);

		await expect(fixture.service.confirm(change.id)).rejects.toMatchObject({
			response: { code: 'ORDER_CHANGE_NOT_APPLICABLE', details: { orderLineId: 'L1', minimumQuantity: '4' } }
		});
		expect(fixture.tables.order_line).toHaveLength(1);
		expect(fixture.order.grandTotal).toBe(100);
	});

	it('checks an ITEM_UPDATE against the state the earlier actions of its change leave (Greptile)', async () => {
		// 5 ordered, 2 shipped, 5 asked back: withdrawing 3 of the return request first makes 2 a valid quantity.
		const fixture = orderFixture({
			lines: [line('L1', { quantity: 5, unitPrice: 20, fulfilledQuantity: 2, returnRequestedQuantity: 5 })]
		});

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{ action: OrderChangeActionType.ITEM_RETURN, referenceId: 'L1', details: { orderLineId: 'L1', quantity: -3 } },
				{ action: OrderChangeActionType.ITEM_UPDATE, referenceId: 'L1', details: { orderLineId: 'L1', quantity: 2 } }
			]
		} as never);

		await fixture.service.confirm(change.id);

		expect(Number(fixture.tables.order_line[0].quantity)).toBe(2);
		expect(Number(fixture.tables.order_line[0].returnRequestedQuantity)).toBe(2);
	});

	it('compares fractional quantities exactly: 0.4 invoiced less 0.1 credited lets the line go to 0.3, not 0.29', async () => {
		// In floating point 0.4 - 0.1 is 0.30000000000000004, which refused a valid update to exactly 0.3.
		const fixture = orderFixture({
			lines: [line('L1', { quantity: 1, unitPrice: 20, invoicedQuantity: 0.4, creditedQuantity: 0.1 })]
		});

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const below = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_UPDATE, referenceId: 'L1', details: { orderLineId: 'L1', quantity: 0.29 } }]
		} as never);

		await expect(fixture.service.confirm(below.id)).rejects.toMatchObject({
			response: { code: 'ORDER_CHANGE_NOT_APPLICABLE', details: { minimumQuantity: '0.3' } }
		});

		// One open change per order: the refused one is withdrawn before the next is opened.
		await fixture.service.cancel(below.id, 'superseded');

		const exact = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_UPDATE, referenceId: 'L1', details: { orderLineId: 'L1', quantity: 0.3 } }]
		} as never);

		await fixture.service.confirm(exact.id);

		expect(Number(fixture.tables.order_line[0].quantity)).toBe(0.3);
	});

	it.each([
		['an exponent form', '5e-1'],
		['a leading point', '.5'],
		['a number', 0.5]
	])('reads %s as the decimal it is when comparing with the floor (Greptile)', async (_form, quantity) => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_UPDATE, referenceId: 'L1', details: { orderLineId: 'L1', quantity } }]
		} as never);

		await fixture.service.confirm(change.id);

		expect(Number(fixture.tables.order_line[0].quantity)).toBe(0.5);
	});

	it('refuses a quantity that is not a figure at all, rather than reading it as zero', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_UPDATE, referenceId: 'L1', details: { orderLineId: 'L1', quantity: 'many' } }]
		} as never);

		await expect(fixture.service.confirm(change.id)).rejects.toMatchObject({ response: { code: 'ORDER_CHANGE_NOT_APPLICABLE' } });
	});

	it('still lowers a quantity to what has moved against the line, and no further', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 5, unitPrice: 20, fulfilledQuantity: 3 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_UPDATE, referenceId: 'L1', details: { orderLineId: 'L1', quantity: 3 } }]
		} as never);

		await fixture.service.confirm(change.id);

		expect(Number(fixture.tables.order_line[0].quantity)).toBe(3);
		expect(fixture.order.grandTotal).toBe(60);
	});

	it('refuses an action that targets a line of another order', async () => {
		const fixture = orderFixture({
			lines: [line('L1', { quantity: 1, unitPrice: 20 }), line('L2', { orderId: 'order-2', quantity: 1, unitPrice: 20 })]
		});

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ITEM_UPDATE,
					referenceId: 'L2',
					details: { orderLineId: 'L2', quantity: 9 }
				}
			]
		} as never);

		// A change cannot reach across aggregates: the line is another order's, whatever its id says.
		await expect(fixture.service.confirm(change.id)).rejects.toThrow(/ORDER_LINE_NOT_FOUND/);
		expect(fixture.tables.order_line[1].quantity).toBe(1);
		expect(fixture.order.grandTotal).toBe(20);
	});

	it('refuses an action that names no line at all', async () => {
		const withoutReference = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await withoutReference.totalsService.recompute('order-1', 'PLACED');

		const change = await withoutReference.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_UPDATE, details: { quantity: 9 } }]
		} as never);

		// The action carries no reference, so it is refused before any lookup happens.
		await expect(withoutReference.service.confirm(change.id)).rejects.toThrow(/ORDER_CHANGE_ACTION_INVALID/);

		const missing = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await missing.totalsService.recompute('order-1', 'PLACED');

		const dangling = await missing.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ITEM_UPDATE,
					referenceId: 'no-such-line',
					details: { orderLineId: 'no-such-line', quantity: 9 }
				}
			]
		} as never);

		// A line that does not exist is this service's own answer to give: the lookup reports nothing
		// rather than throwing its generic not-found, so the refusal is the documented 404
		// `ORDER_LINE_NOT_FOUND`, naming the order and the line (doc 06).
		const refusal = await missing.service.confirm(dangling.id).catch((error) => error);

		expect(refusal).toBeInstanceOf(NotFoundException);
		expect(refusal.message).toContain('ORDER_LINE_NOT_FOUND');
		expect(missing.order.grandTotal).toBe(20);
	});

	it('applies a credit line as one credit and one ledger row', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 100 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.CREDIT,
			actions: [
				{
					action: OrderChangeActionType.CREDIT_LINE_ADD,
					amount: 5,
					details: { amount: 5, description: 'Goodwill', referenceType: 'manual' }
				}
			]
		} as never);

		await fixture.service.confirm(change.id);

		expect(fixture.tables.order_credit_line).toHaveLength(1);
		expect(fixture.tables.order_credit_line[0].amount).toBe(5);
		expect(fixture.tables.order_transaction).toHaveLength(1);
		// The ledger row is the *movement*, and a credit is money given back rather than money
		// received: `CREDIT` is a negative row (doc 10 §8.6). It therefore cannot be summed into
		// `paidTotal`, which takes only positive rows of the paid kinds (doc 07 §6.1 step 12) — the
		// credit line above is what reduces what the customer owes.
		expect(fixture.tables.order_transaction[0]).toMatchObject({ amount: -5, type: OrderTransactionType.CREDIT });
		expect(fixture.order.creditTotal).toBe(5);
	});

	// A credit is applied once and counted once. It is written twice — the credit line, which is what
	// `creditTotal` sums (doc 07 §6.1 step 11), and a ledger row recording the movement — but the
	// ledger row is negative (doc 10 §8.6), so `paidTotal` (step 12, positive rows only) leaves it out
	// and `outstandingTotal = grandTotal - creditTotal - paidTotal + refundedTotal` (step 14) subtracts
	// the credit exactly once. Written positive, the same 5.00 was subtracted twice: a 100.00 order
	// reported 90.00 outstanding, and a credit covering the order reported a negative outstanding
	// amount with `isPaymentSettled()` true.
	it('reduces the outstanding amount by the credit exactly once', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 100 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.CREDIT,
			actions: [{ action: OrderChangeActionType.CREDIT_LINE_ADD, amount: 5, details: { amount: 5 } }]
		} as never);

		await fixture.service.confirm(change.id);

		expect(fixture.order.creditTotal).toBe(5);
		expect(fixture.order.paidTotal).toBe(0);
		expect(fixture.order.outstandingTotal).toBe(95);
	});

	it('accumulates partial quantities on a line, reaching the target exactly once', async () => {
		// The order line is the only place this package keeps a partial quantity, so this is where
		// "half the line, then the other half" is decided: the parts must add to the whole exactly, not
		// overshoot it and not overwrite each other.
		const fixture = orderFixture({ lines: [line('L1', { quantity: 5, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const writeOff = async (quantity: number) => {
			const change = await fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [
					{
						action: OrderChangeActionType.WRITE_OFF_ITEM,
						referenceId: 'L1',
						details: { orderLineId: 'L1', quantity }
					}
				]
			} as never);

			return fixture.service.confirm(change.id);
		};

		await writeOff(3);

		expect(fixture.tables.order_line[0].writtenOffQuantity).toBe(3);
		// Two of the five units are still owed.
		expect(await fixture.totalsService.hasOpenShippableLines(fixture.order as never)).toBe(true);
		expect(fixture.order.fulfillmentStatus).toBe(FulfillmentStatus.NOT_FULFILLED);

		await writeOff(2);

		expect(fixture.tables.order_line[0].writtenOffQuantity).toBe(5);
		// `netTarget = 5 - 5 = 0`: every unit is accounted for, exactly once.
		expect(await fixture.totalsService.hasOpenShippableLines(fixture.order as never)).toBe(false);
		expect(fixture.order.fulfillmentStatus).toBe(FulfillmentStatus.FULFILLED);
		// Giving a unit up decides that it is not owed; it does not change what the order cost.
		expect(fixture.order.grandTotal).toBe(100);
	});

	it('accumulates partial return requests on a line without touching the money', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 4, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const request = async (quantity: number) => {
			const change = await fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.RETURN,
				actions: [
					{
						action: OrderChangeActionType.ITEM_RETURN,
						referenceId: 'L1',
						details: { orderLineId: 'L1', quantity }
					}
				]
			} as never);

			return fixture.service.confirm(change.id);
		};

		await request(1);
		await request(2);

		// The second request adds to the first rather than replacing it.
		expect(fixture.tables.order_line[0].returnRequestedQuantity).toBe(3);
		// A requested return is not a refund: the refund happens when the units are received, which is
		// the returns package's step, so the order's money has not moved yet.
		expect(fixture.order.grandTotal).toBe(80);
		expect(fixture.order.refundedTotal).toBe(0);
	});

	it('records a note on the order timeline without touching the totals', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.NOTE_ADD,
					details: { title: 'Called the buyer', description: 'Confirmed the address' }
				}
			]
		} as never);

		await fixture.service.confirm(change.id);

		// The note is written while the action runs, so it lands on the timeline *before* the change's
		// own confirmation — the timeline reads as a record of what happened, in the order it happened.
		expect(timelineOf(fixture)).toEqual(['CHANGE_REQUESTED', 'NOTE_ADDED', 'CHANGE_CONFIRMED']);
		expect(fixture.order.grandTotal).toBe(20);
	});

	it('updates the mutable order properties through a change', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.UPDATE_ORDER_PROPERTIES,
					details: { email: 'buyer@example.com', note: 'Leave at reception' }
				}
			]
		} as never);

		await fixture.service.confirm(change.id);

		expect(fixture.order).toMatchObject({ email: 'buyer@example.com', note: 'Leave at reception' });
	});

	it('writes the new address when the order has none and updates it when it has', async () => {
		const fixture = orderFixture({
			lines: [line('L1', { quantity: 1, unitPrice: 20 })],
			order: {}
		});

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const create = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ADDRESS_UPDATE,
					details: { type: AddressType.SHIPPING, address: { city: 'London' } }
				}
			]
		} as never);

		await fixture.service.confirm(create.id);
		expect(fixture.tables.order_address).toHaveLength(1);
		expect(fixture.tables.order_address[0]).toMatchObject({ type: AddressType.SHIPPING, city: 'London' });

		const update = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{
					action: OrderChangeActionType.ADDRESS_UPDATE,
					details: { type: AddressType.SHIPPING, address: { city: 'Cambridge' } }
				}
			]
		} as never);

		await fixture.service.confirm(update.id);
		// One address per type: a second update replaces it rather than stacking a second row.
		expect(fixture.tables.order_address).toHaveLength(1);
		expect(fixture.tables.order_address[0].city).toBe('Cambridge');
	});

	it('writes an address on the order of the change, whatever order the address names', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })], order: {} });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		for (const city of ['London', 'Cambridge']) {
			const change = await fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [
					{
						action: OrderChangeActionType.ADDRESS_UPDATE,
						details: {
							type: AddressType.SHIPPING,
							address: { id: 'address-of-order-2', orderId: 'order-2', tenantId: 'tenant-2', city }
						}
					}
				]
			} as never);

			await fixture.service.confirm(change.id);
		}

		expect(fixture.tables.order_address).toHaveLength(1);

		const [address] = fixture.tables.order_address;

		expect(address).toMatchObject({ orderId: 'order-1', city: 'Cambridge' });
		expect(address.id).not.toBe('address-of-order-2');
		expect(address.tenantId).not.toBe('tenant-2');
	});

	it.each([OrderChangeActionType.SHIPPING_UPDATE, OrderChangeActionType.SHIPPING_REMOVE])(
		'refuses a %s that names the delivery choice of another order',
		async (action) => {
			const fixture = orderFixture({
				lines: [line('L1', { quantity: 1, unitPrice: 20 })],
				shippingMethods: [{ id: 'S2', orderId: 'order-2', name: 'Flat', amount: 5, isTaxInclusive: false }]
			});

			await fixture.totalsService.recompute('order-1', 'PLACED');

			const change = await fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [{ action, referenceId: 'S2', details: { orderShippingMethodId: 'S2', amount: 0 } }]
			} as never);

			await expect(fixture.service.confirm(change.id)).rejects.toThrow('ORDER_SHIPPING_METHOD_NOT_FOUND');

			expect(fixture.tables.order_shipping_method).toHaveLength(1);
			expect(fixture.tables.order_shipping_method[0]).toMatchObject({ orderId: 'order-2', amount: 5 });
		}
	);

	it('refuses a delivery change that names no delivery choice', async () => {
		const fixture = orderFixture({
			lines: [line('L1', { quantity: 1, unitPrice: 20 })],
			shippingMethods: [{ id: 'S1', orderId: 'order-1', name: 'Flat', amount: 5, isTaxInclusive: false }]
		});

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.SHIPPING_UPDATE, details: { amount: 0 } }]
		} as never);

		await expect(fixture.service.confirm(change.id)).rejects.toThrow('ORDER_CHANGE_ACTION_INVALID');

		expect(fixture.tables.order_shipping_method[0].amount).toBe(5);
	});
});

describe('OrderChangeService — the record a change leaves (doc 10 §6.6)', () => {
	it('marks every action applied, with the instant it was applied', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [
				{ action: OrderChangeActionType.ITEM_UPDATE, referenceId: 'L1', details: { orderLineId: 'L1', note: 'gift' } },
				{ action: OrderChangeActionType.SHIPPING_ADD, details: { name: 'Flat', amount: 5 } }
			]
		} as never);

		// Submitted order is preserved as `ordering`, which is the order the actions run in.
		expect(fixture.tables.order_change_action.map((action: any) => action.ordering)).toEqual([0, 1]);
		expect(fixture.tables.order_change_action.every((action: any) => action.applied === false)).toBe(true);

		const applied = await fixture.service.confirm(change.id);

		expect(fixture.tables.order_change_action.every((action: any) => action.applied === true)).toBe(true);
		expect(fixture.tables.order_change_action.every((action: any) => action.appliedAt instanceof Date)).toBe(true);
		// A stable order, so a reader can see what the change did in the sequence it did it.
		expect(applied.change.actions?.map((action: any) => action.ordering)).toEqual([0, 1]);
	});

	it('records the request and the confirmation on the order timeline', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_ADD, details: { title: 'X', quantity: 1, unitPrice: 1 } }]
		} as never);

		expect(timelineOf(fixture)).toEqual(['CHANGE_REQUESTED']);

		await fixture.service.confirm(change.id);

		expect(timelineOf(fixture)).toEqual(['CHANGE_REQUESTED', 'CHANGE_CONFIRMED']);

		for (const entry of fixture.tables.order_history) {
			expect(entry.orderId).toBe('order-1');
			expect(entry.metadata).toMatchObject({ changeId: change.id, changeType: OrderChangeType.EDIT });
		}
	});

	it('bumps the order version once, through the totals writer, and leaves the change announcing it', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_ADD, details: { title: 'X', quantity: 1, unitPrice: 1 } }]
		} as never);

		// The change announces the version it will produce: the order stands at version 2 after
		// placement, so applying this change commits version 3.
		expect(change.version).toBe(fixture.order.version + 1);

		await fixture.service.confirm(change.id);

		// One committed version, and one summary row describing it.
		expect(fixture.order.version).toBe(3);
		expect(fixture.tables.order_summary.map((summary: any) => summary.version)).toEqual([2, 3]);
		expect(fixture.tables.order_summary[1].reason).toBe('CHANGE_CONFIRMED');

		// The change's version is not a lock and is never incremented: it still says which order version
		// the change produced, which is the one fact the column is named for and the one the index over
		// it answers. A change has no version of its own — the order's is the aggregate's lock.
		expect(fixture.tables.order_change[0].version).toBe(change.version);
		expect(fixture.tables.order_change[0].version).toBe(fixture.order.version);
	});

	it('refuses a decision based on an order version that has moved on, and writes nothing', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_ADD, details: { title: 'X', quantity: 1, unitPrice: 1 } }]
		} as never);
		const readAt = fixture.order.version;

		// Another caller moved the order on — a payment reconciled, a line fulfilled — while this one
		// still held the version it read. The decision is refused by the order's own conditional update,
		// which is the aggregate's lock, and the refusal happens before the change is written.
		await fixture.totalsService.recompute('order-1', 'PAYMENT_RECONCILED');

		await expect(
			fixture.service.decline(change.id, 'Out of policy', { wildcard: false, versions: [readAt] })
		).rejects.toMatchObject({ code: 'ENTITY_VERSION_CONFLICT', status: 409 });

		expect(fixture.tables.order_change[0].status).toBe(OrderChangeStatus.PENDING);
		expect(fixture.tables.order_change[0].declinedAt).toBeUndefined();

		// The version the caller actually holds is accepted: the change is written under the order write
		// that proved it.
		const declined = await fixture.service.decline(change.id, 'Out of policy', {
			wildcard: false,
			versions: [fixture.order.version]
		});

		expect(declined.status).toBe(OrderChangeStatus.DECLINED);
		expect(fixture.order.version).toBe(readAt + 2);
	});

	it('refuses a confirmation based on a stale order version before it applies anything', async () => {
		// `confirm` applies every action and only then reaches the version-predicated write of the order,
		// so a refusal that arrives from that write arrives *after* the change has landed. The check is
		// therefore made first, and this case is what holds it there.
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const change = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_ADD, details: { title: 'X', quantity: 1, unitPrice: 1 } }]
		} as never);
		const readAt = fixture.order.version;
		const linesBefore = fixture.tables.order_line.length;

		// Another caller moved the order on while this one still held the version it read.
		await fixture.totalsService.recompute('order-1', 'PAYMENT_RECONCILED');

		await expect(fixture.service.confirm(change.id, { wildcard: false, versions: [readAt] })).rejects.toMatchObject({
			code: 'ENTITY_VERSION_CONFLICT',
			status: 409
		});

		// Control: the action was not applied, the line it would have added is not there, and the change
		// is still open — a caller told nothing happened must not be reading half an applied change.
		expect(fixture.tables.order_line).toHaveLength(linesBefore);
		expect(fixture.tables.order_change[0].status).toBe(OrderChangeStatus.PENDING);
		expect(fixture.tables.order_change_action[0].applied).toBe(false);
	});

	it('refuses to apply a change twice, and refuses one that was declined', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await fixture.totalsService.recompute('order-1', 'PLACED');

		const applied = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: [{ action: OrderChangeActionType.ITEM_ADD, details: { title: 'X', quantity: 1, unitPrice: 1 } }]
		} as never);

		await fixture.service.confirm(applied.id);
		await expect(fixture.service.confirm(applied.id)).rejects.toThrow(/ORDER_CHANGE_ALREADY_APPLIED/);
		// The second attempt did not add a second line.
		expect(fixture.tables.order_line).toHaveLength(2);

		const declined = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.RETURN,
			actions: [{ action: OrderChangeActionType.ITEM_RETURN, referenceId: 'L1', details: { orderLineId: 'L1', quantity: 1 } }]
		} as never);

		await fixture.service.decline(declined.id, 'Out of policy');
		await expect(fixture.service.confirm(declined.id)).rejects.toThrow(/ORDER_CHANGE_NOT_APPLICABLE/);
		expect(fixture.tables.order_change[1].metadata).toMatchObject({ declineReason: 'Out of policy' });
	});
});

describe('OrderChangeService — exclusivity and validation (doc 10 §6.2, §6.4)', () => {
	it('refuses a second change while one holds the order', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });
		const action = [{ action: OrderChangeActionType.ITEM_ADD, details: { title: 'X', quantity: 1, unitPrice: 1 } }];

		const first = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: action
		} as never);

		await expect(
			fixture.service.create({ orderId: 'order-1', changeType: OrderChangeType.EDIT, actions: action } as never)
		).rejects.toMatchObject({
			response: {
				code: 'ORDER_CHANGE_IN_PROGRESS',
				details: { changeId: first.id, status: OrderChangeStatus.PENDING }
			}
		});
		expect(fixture.tables.order_change).toHaveLength(1);
	});

	it('releases the slot when a change is applied, declined or cancelled', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });
		const request = () =>
			fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }]
			} as never);

		const applied = await request();
		await fixture.service.confirm(applied.id);
		const declined = await request();
		await fixture.service.decline(declined.id);
		const cancelled = await request();
		await fixture.service.cancel(cancelled.id);

		expect(fixture.tables.order_change.map((change: any) => change.status)).toEqual([
			OrderChangeStatus.APPLIED,
			OrderChangeStatus.DECLINED,
			OrderChangeStatus.CANCELED
		]);
		expect(await fixture.service.findOpenForOrder('order-1')).toEqual([]);
		// The slot is free again.
		await expect(request()).resolves.toMatchObject({ orderId: 'order-1' });
	});

	it('asks for approval on anything that is not a staff edit', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });
		const note = [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }];

		const edit = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: note
		} as never);
		await fixture.service.decline(edit.id);

		// A return asks for a decision; a staff edit that holds the permission does not.
		const returned = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.RETURN,
			actions: note
		} as never);
		await fixture.service.decline(returned.id);

		const gated = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			metadata: { requireApproval: true },
			actions: note
		} as never);

		expect(edit.status).toBe(OrderChangeStatus.PENDING);
		expect(returned.status).toBe(OrderChangeStatus.REQUESTED);
		expect(gated.status).toBe(OrderChangeStatus.REQUESTED);
	});

	it('refuses a change with no actions and a change against an archived order', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await expect(
			fixture.service.create({ orderId: 'order-1', changeType: OrderChangeType.EDIT, actions: [] } as never)
		).rejects.toThrow(/ORDER_CHANGE_EMPTY/);

		fixture.order.status = OrderStatus.ARCHIVED;

		await expect(
			fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }]
			} as never)
		).rejects.toThrow(/ORDER_ARCHIVED/);
	});

	it('refuses a fulfilment action rather than recording one it cannot apply', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 2, unitPrice: 20 })] });

		// The fulfilment package is not installed alongside this one, and an operator who believed a
		// shipment had been created would not ship the order at all.
		await expect(
			fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [
					{
						action: OrderChangeActionType.FULFILLMENT_CREATE,
						referenceId: 'L1',
						details: { lines: [{ orderLineId: 'L1', quantity: 1 }] }
					}
				]
			} as never)
		).rejects.toMatchObject({
			response: {
				code: 'ORDER_CHANGE_ACTION_NOT_SUPPORTED',
				details: { action: OrderChangeActionType.FULFILLMENT_CREATE }
			}
		});

		expect(fixture.tables.order_change).toHaveLength(0);
		expect(fixture.tables.order_change_action).toHaveLength(0);
	});

	it('refuses a change that removes a line and fulfils the same line', async () => {
		// The actions are validated as a **set**, and a self-contradicting set is refused as such
		// before the owner of an action is consulted: "a fulfilment cannot reference a line that the
		// same change removes" is true whoever applies it, so the caller hears about its own change
		// rather than only that the fulfilment package is missing.
		const fixture = orderFixture({ lines: [line('L1', { quantity: 2, unitPrice: 20 })] });

		await expect(
			fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [
					{ action: OrderChangeActionType.ITEM_REMOVE, referenceId: 'L1', details: { orderLineId: 'L1' } },
					{
						action: OrderChangeActionType.FULFILLMENT_CREATE,
						referenceId: 'L1',
						details: { lines: [{ orderLineId: 'L1', quantity: 1 }] }
					}
				]
			} as never)
		).rejects.toMatchObject({
			response: {
				code: 'ORDER_CHANGE_ACTIONS_INCONSISTENT',
				details: { orderLineId: 'L1' }
			}
		});

		// Nothing was recorded against the order, and the line the change would have removed is there.
		expect(fixture.tables.order_change).toHaveLength(0);
		expect(fixture.tables.order_line).toHaveLength(1);
	});

	it('refuses a cancelled order a further fulfilment link', async () => {
		const fixture = orderFixture({
			lines: [line('L1', { quantity: 2, unitPrice: 20 })],
			order: { status: OrderStatus.CANCELED, fulfillmentStatus: FulfillmentStatus.CANCELED }
		});

		await expect(
			fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [
					{
						action: OrderChangeActionType.FULFILLMENT_CREATE,
						referenceId: 'L1',
						details: { lines: [{ orderLineId: 'L1', quantity: 1 }] }
					}
				]
			} as never)
		).rejects.toMatchObject({
			response: {
				code: 'ORDER_CHANGE_ACTION_NOT_SUPPORTED',
				details: { action: OrderChangeActionType.FULFILLMENT_CREATE, owner: '@gauzy/plugin-fulfillment' }
			}
		});

		// Nothing was recorded against the cancelled order, and its state is untouched.
		expect(fixture.tables.order_change).toHaveLength(0);
		expect(fixture.order).toMatchObject({
			status: OrderStatus.CANCELED,
			fulfillmentStatus: FulfillmentStatus.CANCELED
		});
		expect(fixture.tables.order_line[0].fulfilledQuantity).toBe(0);
	});

	it('cancels only the stale changes that still hold the slot', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });
		const note = [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }];

		const stale = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: note
		} as never);
		// Requested two days ago: past the 24-hour window the job sweeps at.
		fixture.tables.order_change[0].requestedAt = new Date(Date.now() - 48 * 60 * 60 * 1000);
		await fixture.service.cancel(stale.id);

		const fresh = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: note
		} as never);
		await fixture.service.decline(fresh.id);

		const older = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: note
		} as never);
		fixture.tables.order_change[2].requestedAt = new Date(Date.now() - 48 * 60 * 60 * 1000);

		const swept = await fixture.service.cancelStaleChanges(24);

		expect(swept).toEqual([older.id]);
		expect(fixture.tables.order_change[2].status).toBe(OrderChangeStatus.CANCELED);
		// A terminal change is never swept, however old it is.
		expect(fixture.tables.order_change[1].status).toBe(OrderChangeStatus.DECLINED);
		expect(await fixture.service.findOpenForOrder('order-1')).toEqual([]);
	});

	it('sweeps a change whose age has to be read from when it was created', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });
		const note = [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }];

		const orphan = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: note
		} as never);

		// A row that reached the table by a path the write path does not guard — an import, a data fix,
		// a restore. `create` always states `requestedAt`, and the column is nullable, so the sweep
		// reads the age it can rather than skipping the row for ever and leaving its order locked.
		fixture.tables.order_change[0].requestedAt = undefined;
		fixture.tables.order_change[0].createdAt = new Date(Date.now() - 48 * 60 * 60 * 1000);

		expect(await fixture.service.cancelStaleChanges()).toEqual([orphan.id]);
		expect(fixture.tables.order_change[0].status).toBe(OrderChangeStatus.CANCELED);
	});

	it('sweeps a row with neither stamp only when it is old enough to be judged by nothing else', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });
		const note = [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }];

		const undated = await fixture.service.create({
			orderId: 'order-1',
			changeType: OrderChangeType.EDIT,
			actions: note
		} as never);

		// Both stamps absent: there is no age to compare, and cancelling a change on no evidence would
		// release a slot a caller may still be using. It stays, and it is the one row the sweep cannot
		// judge — which is why the fallback above is worth having and this case is worth stating.
		fixture.tables.order_change[0].requestedAt = undefined;
		fixture.tables.order_change[0].createdAt = undefined;

		expect(await fixture.service.cancelStaleChanges()).toEqual([]);
		expect(fixture.tables.order_change[0].status).toBe(OrderChangeStatus.PENDING);
		expect(await fixture.service.findOpenForOrder('order-1')).toHaveLength(1);
		expect(undated.id).toBeDefined();
	});
});

/**
 * What one run of the staleness sweep reads, what it does with a change it cannot cancel, and whose
 * rows it writes.
 *
 * The sweep runs in `apps/worker`, hourly, with no request behind it, over every tenant's changes:
 *
 * - **it reads only what it has to cancel**: the statement names the two statuses that hold a slot and
 *   the window, a page at a time in id order, and a run stops at its limit — where it used to read the
 *   whole `order_change` table, every tenant's, every hour, and filter it in memory;
 * - **one change it cannot cancel does not hold up the rest**: a change whose order was soft-deleted is
 *   refused by the recomputation, and when that refusal escaped the loop it ended the sweep, every run,
 *   so every stale change after it kept its order locked;
 * - **the rows it writes belong to the order's tenant**: the timeline entry and the summary row of a
 *   swept change carry the order's tenancy, since there is no request to take one from.
 */
describe('OrderChangeService — the staleness sweep’s bounds, isolation and tenancy', () => {
	const note = [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }];
	const twoDaysAgo = () => new Date(Date.now() - 48 * 60 * 60 * 1000);

	/**
	 * Opens one change on each of the fixture's orders and makes every one of them stale.
	 *
	 * @param fixture The fixture.
	 * @param orderIds The orders, one change each — exclusivity allows no more.
	 * @returns The changes, in the order they were opened, which is also their id order.
	 */
	const openStaleChanges = async (fixture: ReturnType<typeof orderFixture>, orderIds: string[]) => {
		const changes = [];

		for (const orderId of orderIds) {
			changes.push(
				await fixture.service.create({ orderId, changeType: OrderChangeType.EDIT, actions: note } as never)
			);
		}

		for (const row of fixture.tables.order_change) {
			row.requestedAt = twoDaysAgo();
		}

		return changes;
	};

	it('leaves a change it cannot cancel for the next run, and cancels the ones after it', async () => {
		const fixture = orderFixture({ orders: [{ id: 'order-2' }] });
		const [orphaned, next] = await openStaleChanges(fixture, ['order-1', 'order-2']);
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

		// The first change's order is gone from every read — soft-deleted, which the order reads exclude —
		// so cancelling it is refused by the recomputation. That refusal is what used to end the sweep.
		fixture.tables.order.splice(0, 1);
		await expect(fixture.service.cancel(orphaned.id)).rejects.toThrow(/ORDER_NOT_FOUND/);

		try {
			expect(await fixture.service.cancelStaleChanges(24)).toEqual([next.id]);
			// The run said which change it left behind, and why.
			expect(warn).toHaveBeenCalledWith(expect.stringContaining(orphaned.id));
		} finally {
			warn.mockRestore();
		}

		// The change after it was cancelled and its order released; the one that could not be is left as
		// it was, for the next run.
		expect(fixture.tables.order_change[1].status).toBe(OrderChangeStatus.CANCELED);
		expect(fixture.tables.order_change[0].status).toBe(OrderChangeStatus.PENDING);
	});

	it('reads only the open changes older than the window, a page at a time, and stops at the run’s limit', async () => {
		const fixture = orderFixture({ orders: [{ id: 'order-2' }, { id: 'order-3' }, { id: 'order-4' }] });
		const [first, second, third] = await openStaleChanges(fixture, ['order-1', 'order-2', 'order-3']);
		// A fresh change on the fourth order, which the window has to leave alone.
		const fresh = await fixture.service.create({
			orderId: 'order-4',
			changeType: OrderChangeType.EDIT,
			actions: note
		} as never);
		const read = jest.spyOn((fixture.service as any).typeOrmRepository, 'find');

		// One change per read, at most two per run.
		expect(await fixture.service.cancelStaleChanges(24, 2, 1)).toEqual([first.id, second.id]);

		const pages = read.mock.calls.map(([options]: any[]) => options);

		expect(pages).toHaveLength(2);
		// The statement states the slot-holding statuses and the window, in two arms — asked before the
		// cutoff, or never asked and created before it — rather than reading the table and filtering it.
		for (const page of pages) {
			expect(page.take).toBe(1);
			expect(page.order).toEqual({ id: 'ASC' });
			expect(page.where).toHaveLength(2);
			expect(page.where[0].status).toEqual(In([OrderChangeStatus.PENDING, OrderChangeStatus.REQUESTED]));
			expect(page.where[0].requestedAt).toBeInstanceOf(FindOperator);
			expect(page.where[0].requestedAt.type).toBe(LessThanOrEqual(new Date()).type);
			expect(page.where[1].requestedAt).toEqual(IsNull());
			expect(page.where[1].createdAt.type).toBe(LessThanOrEqual(new Date()).type);
		}

		// The second page is keyed past the first page's last id, in both arms.
		expect(pages[0].where[0].id).toBeUndefined();
		expect(pages[1].where[0].id).toEqual(MoreThan(first.id));
		expect(pages[1].where[1].id).toEqual(MoreThan(first.id));

		// The run stopped at its limit; the next run takes the change it left, and never the fresh one.
		expect(fixture.tables.order_change.find((row: any) => row.id === third.id).status).toBe(
			OrderChangeStatus.PENDING
		);
		expect(await fixture.service.cancelStaleChanges(24)).toEqual([third.id]);
		expect(fixture.tables.order_change.find((row: any) => row.id === fresh.id).status).toBe(
			OrderChangeStatus.PENDING
		);
	});

	it('resumes the next run where a run stopped at its limit, so changes that always fail cannot fill every run', async () => {
		const fixture = orderFixture({ orders: [{ id: 'order-2' }, { id: 'order-3' }] });
		const [first, second, third] = await openStaleChanges(fixture, ['order-1', 'order-2', 'order-3']);
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

		// The first two changes' orders are gone from every read, so neither can ever be cancelled — and a
		// run may examine two changes. Were every run to start at the lowest id, these two would be all any
		// run reached, and the third change would hold its order for ever.
		fixture.tables.order.splice(0, 2);

		try {
			expect(await fixture.service.cancelStaleChanges(24, 2, 2)).toEqual([]);
			// The next run reads on from where the last one stopped, and reaches the change behind them.
			expect(await fixture.service.cancelStaleChanges(24, 2, 2)).toEqual([third.id]);
			// That run read to the end of the set, so the one after starts over — the two it cannot cancel
			// are examined again rather than forgotten.
			warn.mockClear();
			expect(await fixture.service.cancelStaleChanges(24, 2, 2)).toEqual([]);
			expect(warn).toHaveBeenCalledWith(expect.stringContaining(first.id));
			expect(warn).toHaveBeenCalledWith(expect.stringContaining(second.id));
		} finally {
			warn.mockRestore();
		}

		expect(fixture.tables.order_change.find((row: any) => row.id === third.id).status).toBe(
			OrderChangeStatus.CANCELED
		);
	});

	it('writes the timeline entry and the summary row of a swept change in the order’s tenant', async () => {
		const tenancy = { tenantId: 'tenant-1', organizationId: 'org-1' };
		const fixture = orderFixture({ order: tenancy, lines: [line('L1', { quantity: 1, unitPrice: 20 })] });
		const [stale] = await openStaleChanges(fixture, ['order-1']);

		// The change is the order's, in the order's tenant — which is what a change opened on a request has.
		Object.assign(fixture.tables.order_change[0], tenancy);

		// The request context of this suite has no user, as the worker's scheduler has none, so the only
		// place the tenancy on the rows below can have come from is the order's own rows.
		expect(await fixture.service.cancelStaleChanges(24)).toEqual([stale.id]);

		const entry = fixture.tables.order_history.find((row: any) => row.action === 'CHANGE_CANCELED');
		const summary = fixture.tables.order_summary.find((row: any) => row.reason === 'CHANGE_CANCELED');

		expect(entry).toMatchObject({ orderId: 'order-1', ...tenancy });
		expect(summary).toMatchObject({ orderId: 'order-1', ...tenancy });
	});

	it('cancels each stale change in a persistence context of its own', async () => {
		const state = { units: 0, active: 0, writesOutsideAUnit: 0 };
		const unitOfWork = {
			usesMikroOrm: false,
			run: jest.fn(async (work: () => Promise<unknown>) => {
				state.units++;
				state.active++;

				try {
					return await work();
				} finally {
					state.active--;
				}
			})
		};
		const fixture = orderFixture({ orders: [{ id: 'order-2' }], unitOfWork });
		const [first, second] = await openStaleChanges(fixture, ['order-1', 'order-2']);
		const history = fixture.tables.order_history;
		const push = history.push.bind(history);

		// Every timeline entry the sweep writes is written while a unit is open.
		history.push = (...rows: any[]) => {
			if (state.active === 0) {
				state.writesOutsideAUnit += rows.length;
			}

			return push(...rows);
		};

		expect(await fixture.service.cancelStaleChanges(24)).toEqual([first.id, second.id]);
		// One unit for the page and one per change: under MikroORM each is a fork of its own, so a change
		// whose cancellation failed leaves its unflushed state in its own unit and not in the next one's.
		expect(unitOfWork.run).toHaveBeenCalledTimes(3);
		expect(state.writesOutsideAUnit).toBe(0);
	});
});

/**
 * The entry that runs the sweep, and the schedule it runs on.
 *
 * The sweep is the only thing that ever gives an order's exclusive change slot back, so the two facts
 * asserted here are the two that decide whether it happens at all: the window it states, read from the
 * constant the service itself defaults to, and that a failure inside a run is caught rather than
 * thrown at the scheduler — a sweep that throws at three in the morning is a slot that is never
 * released.
 */
describe('OrderChangeStalenessScheduler — the schedule and the run', () => {
	it('is scheduled hourly, on the method that sweeps, with overlap prevented', () => {
		const { __scheduled } = jest.requireMock('@gauzy/scheduler') as {
			__scheduled: Array<{ key: string; options: Record<string, any> }>;
		};
		const entry = __scheduled.find((job) => job.options.name === ORDER_CHANGE_STALENESS_SCHEDULE);

		expect(entry?.key).toBe('cancelStaleOrderChanges');
		// The platform's own expression rather than a literal: `@nestjs/schedule` spells the hourly
		// entry `0 0-23/1 * * *`, and a test that restated the string would fail on its next revision
		// for a reason that is not about this job.
		expect(entry?.options.cron).toBe(CronExpression.EVERY_HOUR);
		expect(entry?.options.preventOverlap).toBe(true);
	});

	it('asks the service for the window the package states, and answers what it cancelled', async () => {
		const changes = { cancelStaleChanges: jest.fn().mockResolvedValue(['change-1']) };
		const scheduler = new OrderChangeStalenessScheduler(changes as never);

		await expect(scheduler.cancelStaleOrderChanges()).resolves.toEqual(['change-1']);
		expect(changes.cancelStaleChanges).toHaveBeenCalledWith(ORDER_CHANGE_STALE_HOURS);
	});

	it('answers nothing rather than throwing when the sweep cannot run', async () => {
		const changes = { cancelStaleChanges: jest.fn().mockRejectedValue(new Error('the table is locked')) };
		const scheduler = new OrderChangeStalenessScheduler(changes as never);

		await expect(scheduler.cancelStaleOrderChanges()).resolves.toBeUndefined();
	});
});

/**
 * A change and its actions name kinds the columns carry (R2-G24).
 *
 * `requestOrderEdit` declares `changeType` and `actions[].action` as `String`, so a value outside the
 * enumeration reached the varchar columns — past their length a database error (500), below it a stored row
 * the apply step cannot interpret. `POST /orders/:id/changes` refuses the same values with `@IsEnum`; the
 * service now refuses them for every caller, before anything is read or written.
 */
describe('OrderChangeService — the kinds a change names (R2-G24)', () => {
	it('refuses a change type outside the enumeration with 400, and writes nothing', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await expect(
			fixture.service.create({
				orderId: 'order-1',
				changeType: 'REFUND_EVERYTHING_PLEASE',
				actions: [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }]
			} as never)
		).rejects.toMatchObject({
			status: 400,
			code: 'VALIDATION_INVALID_ENUM',
			details: { field: 'changeType', reason: 'ORDER_CHANGE_TYPE_INVALID' }
		});
		expect(fixture.tables.order_change ?? []).toHaveLength(0);
	});

	it('refuses an action outside the enumeration with 400, and writes nothing', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await expect(
			fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [
					{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } },
					{ action: 'ITEM_TELEPORT', details: {} }
				]
			} as never)
		).rejects.toMatchObject({
			status: 400,
			code: 'VALIDATION_INVALID_ENUM',
			details: { field: 'action', value: 'ITEM_TELEPORT', reason: 'ORDER_CHANGE_ACTION_INVALID' }
		});
		expect(fixture.tables.order_change ?? []).toHaveLength(0);
		expect(fixture.tables.order_change_action ?? []).toHaveLength(0);
	});

	it('still creates a change whose kinds are members', async () => {
		const fixture = orderFixture({ lines: [line('L1', { quantity: 1, unitPrice: 20 })] });

		await expect(
			fixture.service.create({
				orderId: 'order-1',
				changeType: OrderChangeType.EDIT,
				actions: [{ action: OrderChangeActionType.NOTE_ADD, details: { title: 'note' } }]
			} as never)
		).resolves.toMatchObject({ orderId: 'order-1' });
	});
});
