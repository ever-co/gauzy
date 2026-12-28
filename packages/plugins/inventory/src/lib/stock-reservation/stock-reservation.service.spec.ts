/**
 * Three module boundaries are doubled here, and the reason is the same for all three.
 *
 * `@gauzy/core` boots the whole application graph from its barrel — configuration, the ORM, the job
 * registry, the module scanner — none of which a reservation service needs and none of which is
 * available outside a running application; its nested `uuid` is ESM-only, so reading one entity would
 * fail under jest. `@gauzy/config` reads the process environment at import time. Both are therefore
 * doubled at the module boundary, and **the services under test are the real ones**: the reservation
 * service and the real ledger engine it writes every transition through.
 */
jest.mock('@gauzy/core', () => {
	const { NotFoundException } = require('@nestjs/common');

	/**
	 * The platform’s conditional write and its reader for the version a request accepted. The engine
	 * under test reaches both through the barrel being replaced here, so the shared double answers for
	 * both — the kernel’s own behaviour, decided rather than stubbed.
	 */
	const { commitVersionedUpdate, versionExpectationOf } = require('../testing/versioned-write.double');

	/** A no-op decorator factory: the entities are declared but never mapped onto a database here. */
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(
			protected readonly typeOrmRepository: any,
			protected readonly mikroOrmRepository?: any
		) {}

		get ormType(): string {
			return 'typeorm';
		}

		async findOneByIdString(id: any): Promise<any> {
			if (!id) {
				throw new NotFoundException('The requested record was not found');
			}

			const record = await this.typeOrmRepository.findOne({ where: { id } });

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

		async paginate(options: any = {}): Promise<any> {
			const [items, total] = await this.typeOrmRepository.findAndCount(options);

			return { items, total };
		}
	}

	return {
		// The statement helpers are pure and dialect-driven; loading the real module here would pull
		// `@gauzy/config` and the request context into a suite that doubles the barrel on purpose.
		quoteIdentifier: (identifier: string) => `"${identifier}"`,
		prepareSQLQuery: (query: string) => query,
		TenantAwareCrudService,
		// Whose document a hold names is pinned in stock-reservation-references.db.spec.ts, against a database.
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
		Product: class Product {},
		ProductVariant: class ProductVariant {},
		Warehouse: class Warehouse {},
		WarehouseProduct: class WarehouseProduct {},
		WarehouseProductVariant: class WarehouseProductVariant {},
		User: class User {},
		Sequence: class Sequence {},
		// The kernel helpers the ledger engine imports beside the entities above. Both decide rather than
		// answer unconditionally, so a versioned write is refused here as it is refused in production.
		commitVersionedUpdate,
		versionExpectationOf,
		RequestContext: {
			// The engine reads the version the current request accepted from here, and a unit test has no
			// request: the accepted version is then absent, which is the case the engine's own
			// compare-and-set covers.
			currentRequest: () => null,
			currentUser: () => null,
			currentUserId: () => null,
			// The tenant and the organization a row is stamped with, stated where the module is replaced
			// because a jest mock factory cannot read a fixture constant declared below it.
			currentTenantId: () => '00000000-0000-4000-8000-000000000001',
			currentOrganizationId: () => '00000000-0000-4000-8000-000000000002',
			currentEmployeeId: () => null,
			hasPermission: () => false
		}
	};
});

jest.mock(
	'@gauzy/config',
	() => ({
		isMySQL: () => false,
		isPostgres: () => false,
		isSqlite: () => true,
		DatabaseTypeEnum: {
			mongodb: 'mongodb',
			sqlite: 'sqlite',
			betterSqlite3: 'better-sqlite3',
			postgres: 'postgres',
			mysql: 'mysql'
		}
	})
);

import { FindOperator } from 'typeorm';
import { Product, ProductVariant, Warehouse, WarehouseProduct, WarehouseProductVariant } from '@gauzy/core';
import { StockMovementType, StockReservationReferenceType, StockReservationStatus } from '../inventory.enums';
import { InventoryErrorCode, inventoryError } from '../inventory.errors';
import { StockLevelService } from '../stock-level/stock-level.service';
import { StockMovement } from '../stock-movement/stock-movement.entity';
import { StockReservation } from './stock-reservation.entity';
import { EXPIRY_SWEEP_SKIP_LIMIT, StockReservationService } from './stock-reservation.service';

/**
 * Holds on stock.
 *
 * A reservation is what stands between a buyer and an oversell, so the properties the specification
 * fixes are the ones this suite pins (doc 09 §5, §15):
 *
 * - a hold is written **beside the ledger row that explains it**: `reserve` writes the reservation and
 *   a `RESERVATION` movement in one step, and `release` writes `RELEASED` and a `RELEASE` movement —
 *   so `reservedQuantity` is always the sum of the `ACTIVE` rows (INV-03, P4.3);
 * - `quantity`, `warehouseId` and `variantId` are written once and never change; only the status, the
 *   expiry and the document a hold belongs to may move (INV-18), which is what makes a hold safe to
 *   re-point from a cart to an order at placement;
 * - a hold is closed **at most once**: releasing a released hold is refused rather than applied twice,
 *   so the reserved quantity cannot be given back twice (P4.7);
 * - availability decides a new hold, and the numbers that decided a refusal are reported with it;
 * - the expiry sweep closes the holds whose instant has passed and leaves the rest, and a second sweep
 *   of the same holds is a no-op.
 *
 * The clock is injected wherever an expiry decides the verdict: the TTL of a hold and the sweep's
 * window are both read from it, and neither is allowed to depend on when the suite runs.
 *
 * Both services are constructed directly over an in-memory double of the connection. The double keeps
 * a real snapshot so a refused write leaves nothing behind, and it applies the compare-and-set the
 * ledger engine uses for real — including the case where a competing writer won the row between the
 * availability read and the write.
 */

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORG = '00000000-0000-4000-8000-000000000002';
const WAREHOUSE = '00000000-0000-4000-8000-000000000010';
const PRODUCT = '00000000-0000-4000-8000-000000000020';
const VARIANT = '00000000-0000-4000-8000-000000000030';
const CART = '00000000-0000-4000-8000-000000000040';
const ORDER = '00000000-0000-4000-8000-000000000041';

/** The programme's frozen clock: every expiry verdict below is decided by it and not by the wall clock. */
const AT = new Date('2026-01-15T12:00:00.000Z');
const MINUTE = 60_000;

type Row = Record<string, any>;

/** How a competing writer interferes with the ledger engine's compare-and-set. */
interface IContention {
	loseAttempts: number;
	competingQuantityDelta: number;
}

/**
 * The in-memory stand-in for the connection both services write through.
 *
 * @param tables The whole datastore.
 * @param options.contention How a competing writer interferes with the compare-and-set.
 */
function datastore(tables: Record<string, Row[]>, options: { contention?: IContention } = {}) {
	const entityToTable = new Map<unknown, string>([
		[Product, 'product'],
		[ProductVariant, 'product_variant'],
		[Warehouse, 'warehouse'],
		[WarehouseProduct, 'warehouse_product'],
		[WarehouseProductVariant, 'warehouse_product_variant'],
		[StockMovement, 'stock_movement'],
		[StockReservation, 'stock_reservation']
	]);
	let sequence = 0;
	const contention = options.contention ?? { loseAttempts: 0, competingQuantityDelta: 0 };
	let casLosses = contention.loseAttempts;
	const committedElsewhere = new Map<string, Row>();

	const rows = (entity: unknown): Row[] => {
		const table = entityToTable.get(entity);

		if (!table) {
			throw new Error('the in-memory double was handed an entity it does not know');
		}

		return tables[table];
	};
	const same = (left: unknown, right: unknown) => String(left ?? '') === String(right ?? '');
	const snapshot = (): Record<string, Row[]> =>
		Object.fromEntries(
			Object.entries(tables).map(([table, tableRows]) => [table, tableRows.map((row) => ({ ...row }))])
		);
	const restore = (copy: Record<string, Row[]>) => {
		for (const [table, tableRows] of Object.entries(copy)) {
			tables[table] = tableRows;
		}
		// A competing writer's commit is not the engine's to roll back.
		for (const [levelId, state] of committedElsewhere) {
			const level = tables.warehouse_product_variant.find((row) => row.id === levelId);

			if (level) {
				Object.assign(level, state);
			}
		}
	};
	/** One column's condition, including the comparison the expiry sweep builds with `LessThanOrEqual`. */
	const matches = (row: Row, where: Row = {}) =>
		Object.entries(where).every(([field, expected]) => {
			if (expected instanceof FindOperator) {
				const value = row[field];

				switch (expected.type) {
					case 'lessThanOrEqual':
						return new Date(value).getTime() <= new Date(expected.value as Date).getTime();
					case 'moreThanOrEqual':
						return new Date(value).getTime() >= new Date(expected.value as Date).getTime();
					case 'isNull':
						return value === null || value === undefined;
					case 'not':
						// `Not(In([...]))` is how the expiry sweep leaves out the holds it could not close.
						// TypeORM unwraps a nested operator's value, so the set arrives here as the array itself.
						if (Array.isArray(expected.value)) {
							return !(expected.value as unknown[]).some((candidate) => same(value, candidate));
						}

						return !same(value, expected.value);
					default:
						throw new Error(`the in-memory double does not implement the "${expected.type}" operator`);
				}
			}

			if (expected === undefined) {
				return true;
			}

			return same(row[field], expected);
		});
	const ordered = (found: Row[], order?: Record<string, 'ASC' | 'DESC'>) => {
		const columns = Object.keys(order ?? {});

		if (!columns.length) {
			return found;
		}

		return [...found].sort((left, right) => {
			for (const column of columns) {
				const a = left[column] instanceof Date ? left[column].getTime() : left[column];
				const b = right[column] instanceof Date ? right[column].getTime() : right[column];

				if (a === b) {
					continue;
				}

				const direction = order?.[column] === 'DESC' ? -1 : 1;

				return (a > b ? 1 : -1) * direction;
			}

			return 0;
		});
	};
	const levels = (conditions: Array<{ sql: string; params: Row }>): Row[] =>
		tables.warehouse_product_variant.filter((level) => {
			for (const condition of conditions) {
				if (/aggregate\.warehouseId/.test(condition.sql)) {
					const aggregate = tables.warehouse_product.find((row) => same(row.id, level.warehouseProductId));

					if (!same(aggregate?.warehouseId, condition.params.warehouseId)) {
						return false;
					}
				}
				if (/level\.variantId/.test(condition.sql) && !same(level.variantId, condition.params.variantId)) {
					return false;
				}
			}

			return true;
		});
		/**
	 * Reads the delta out of the SQL the engine builds for its aggregate update.
	 *
	 * The engine binds its delta as a named parameter now (`"quantity" + :quantityDelta`, handed over
	 * through `setParameters`) and used to interpolate it as a literal; the double reads both spellings,
	 * so it pins neither. The parameters arrive from the caller because they live in the query builder's
	 * closure, not beside the in-memory tables.
	 */
	const deltaFrom = (value: unknown, boundParams: Row = {}): number => {
		const sql = typeof value === 'function' ? String((value as () => string)()) : String(value);
		const literal = /"\s*\+\s*(-?\d+(?:\.\d+)?)/.exec(sql);
		if (literal) {
			return Number(literal[1]);
		}

		const bound = /"\s*\+\s*:(\w+)/.exec(sql);
		if (bound) {
			return Number(boundParams[bound[1]]);
		}

		throw new Error(`the in-memory double cannot read a delta out of "${sql}"`);
	};

	let manager: any;
	const createQueryBuilder = (entity?: unknown): any => {
		let target = entity;
		let rawSelect: string | null = null;
		let updateSpec: Row | null = null;
		const conditions: Array<{ sql: string; params: Row }> = [];
		const query: any = {
			innerJoin: () => query,
			leftJoin: () => query,
			select: (first: unknown, second?: string) => {
				if (!Array.isArray(first) && typeof second === 'string') {
					rawSelect = String(first);
				}

				return query;
			},
			addSelect: () => query,
			limit: () => query,
			orderBy: () => query,
			setLock: () => query,
			where: (sql: string, params: Row = {}) => {
				conditions.push({ sql, params });

				return query;
			},
			andWhere: (sql: string, params: Row = {}) => {
				conditions.push({ sql, params });

				return query;
			},

			// The statement names its parameters in a call of their own, after the predicate that uses
			// them; `execute` reads one map, so they join the condition the predicate pushed.
			setParameters: (params: Row = {}) => {
				const last = conditions[conditions.length - 1];

				if (last) {
					last.params = { ...last.params, ...params };
				} else {
					conditions.push({ sql: '', params });
				}

				return query;
			},
			update: (entityToUpdate: unknown) => {
				target = entityToUpdate;

				return query;
			},
			set: (spec: Row) => {
				updateSpec = spec;

				return query;
			},
			getMany: async () => (target === WarehouseProductVariant ? levels(conditions) : rows(target)),
			getOne: async () => {
				const found = target === WarehouseProductVariant ? levels(conditions) : rows(target);

				return found[0] ?? null;
			},
			getRawOne: async () => {
				const params = conditions.reduce<Row>((all, one) => ({ ...all, ...one.params }), {});

				if (/SUM\(reservation\.quantity\)/.test(rawSelect ?? '')) {
					const total = tables.stock_reservation
						.filter(
							(reservation) =>
								same(reservation.variantId, params.variantId) &&
								same(reservation.warehouseId, params.warehouseId) &&
								same(reservation.status, params.status)
						)
						.reduce((sum, reservation) => sum + Number(reservation.quantity ?? 0), 0);

					return { total };
				}
				if (/SUM\(movement\.quantity\)/.test(rawSelect ?? '')) {
					const total = tables.stock_movement
						.filter(
							(movement) =>
								same(movement.variantId, params.variantId) &&
								same(movement.warehouseId, params.warehouseId)
						)
						.reduce((sum, movement) => sum + Number(movement.quantity ?? 0), 0);

					return { total };
				}

				throw new Error(`the in-memory double does not implement the raw read "${rawSelect}"`);
			},
			execute: async () => {
				if (!updateSpec) {
					throw new Error('the in-memory double only implements an UPDATE');
				}

				const id = conditions.find((condition) => condition.params.id)?.params.id;
				const version = conditions.find((condition) => condition.params.version)?.params.version;
				const row = rows(target).find((candidate) => same(candidate.id, id));

				if (!row) {
					return { affected: 0 };
				}

				if (version !== undefined && casLosses > 0) {
					casLosses -= 1;
					row.version = Number(row.version ?? 1) + 1;
					row.quantity = Number(row.quantity ?? 0) + contention.competingQuantityDelta;
					committedElsewhere.set(row.id, {
						version: row.version,
						quantity: row.quantity,
						reservedQuantity: row.reservedQuantity
					});

					return { affected: 0 };
				}

				for (const [column, value] of Object.entries(updateSpec)) {
					row[column] = typeof value === 'function' ? Number(row[column] ?? 0) + deltaFrom(value, conditions.reduce<Row>((all, one) => ({ ...all, ...one.params }), {})) : value;
				}

				return { affected: 1 };
			}
		};

		return query;
	};

	manager = {
		connection: { options: { type: 'better-sqlite3' } },
		createQueryBuilder,
		create: (entity: unknown, partial: Row) => ({ ...partial }),
		save: async (entity: unknown, rowOrRows: any) => {
			const list = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];

			for (const row of list) {
				const table = rows(entity);
				const index = row.id ? table.findIndex((candidate) => same(candidate.id, row.id)) : -1;

				if (index >= 0) {
					table[index] = { ...table[index], ...row };
					continue;
				}

				if (!row.id) {
					row.id = `${String(entityToTable.get(entity))}-${++sequence}`;
				}

				table.push(row);
			}

			return Array.isArray(rowOrRows) ? list : list[0];
		},
		insert: async (entity: unknown, partial: Row) => {
			const row = { id: `${String(entityToTable.get(entity))}-${++sequence}`, ...partial };

			rows(entity).push(row);

			return row;
		},
		findOne: async (entity: unknown, options: any = {}) =>
			rows(entity).find((row) => matches(row, options.where)) ?? null,
		find: async (entity: unknown, options: any = {}) =>
			ordered(
				rows(entity).filter((row) => matches(row, options.where)),
				options.order
			),
		count: async (entity: unknown, options: any = {}) =>
			rows(entity).filter((row) => matches(row, options.where)).length,
		update: async (entity: unknown, criteria: unknown, patch: Row) => {
			const where = typeof criteria === 'object' ? criteria : { id: criteria };
			const matching = rows(entity).filter((candidate) => matches(candidate, where));

			for (const row of matching) {
				Object.assign(row, patch);
			}

			return { affected: matching.length };
		},
		delete: async (entity: unknown, criteria: unknown) => {
			const ids = Array.isArray(criteria) ? criteria : [criteria];
			const table = rows(entity);
			let affected = 0;

			for (const id of ids) {
				const index = table.findIndex((candidate) => same(candidate.id, id));

				if (index >= 0) {
					table.splice(index, 1);
					affected += 1;
				}
			}

			return { affected };
		},
		query: async (sql: string, params: any[] = []) => {
			if (/SET LOCAL lock_timeout|set_config\('lock_timeout'|SET SESSION innodb_lock_wait_timeout/.test(sql)) {
				return [];
			}
			if (/FOR UPDATE/.test(sql)) {
				return [];
			}
			if (/FROM "product_variant"/.test(sql)) {
				const variant = tables.product_variant.find((row) => same(row.id, params[0]));

				return variant ? [{ productId: variant.productId }] : [];
			}

			throw new Error(`the in-memory double does not implement the statement "${sql}"`);
		}
	};

	/**
	 * The transaction both the connection and the manager hand out: the callback sees the same
	 * datastore, and a throw from anywhere inside it puts the datastore back exactly as it was — which
	 * is the property every "nothing was written" assertion below depends on. A competing writer's
	 * committed change survives, because in the world this stands in for it was committed elsewhere.
	 */
	manager.transaction = async (run: (transactional: any) => Promise<any>) => {
		const copy = snapshot();

		try {
			return await run(manager);
		} catch (error) {
			restore(copy);
			throw error;
		}
	};

	const dataSource: any = {
		manager,
		createQueryBuilder,
		transaction: manager.transaction
	};
	/**
	 * The reservation repository the service is constructed with: the same datastore, reached the way
	 * the real repository reaches it, so a write made through either one is visible to the other.
	 */
	const reservationRepository: any = {
		manager,
		createQueryBuilder: () => createQueryBuilder(StockReservation),
		metadata: { tableName: 'stock_reservation', hasColumnWithPropertyPath: () => false },
		create: (partial: Row) => ({ ...partial }),
		save: async (entity: any) => manager.save(StockReservation, entity),
		find: async (options: any = {}) => {
			const found = ordered(
				tables.stock_reservation.filter((row) => matches(row, options.where)),
				options.order
			);

			return options.take ? found.slice(0, options.take) : found;
		},
		findOne: async (options: any = {}) =>
			tables.stock_reservation.find((row) => matches(row, options.where)) ?? null,
		findAndCount: async (options: any = {}) => {
			const items = tables.stock_reservation.filter((row) => matches(row, options.where));

			return [items, items.length];
		},
		count: async () => tables.stock_reservation.length,
		update: async (criteria: any, patch: Row) => manager.update(StockReservation, criteria?.id ?? criteria, patch),
		delete: async (criteria: any) => manager.delete(StockReservation, criteria?.id ?? criteria)
	};

	return {
		dataSource,
		manager,
		tables,
		reservationRepository,
		level: () => tables.warehouse_product_variant[0],
		ledger: () => tables.stock_movement,
		reservations: () => tables.stock_reservation
	};
}

/**
 * Lets another call release one hold after this one read it and before its first write lands.
 *
 * @param store The fixture's datastore.
 * @param id The hold the other call releases.
 */
function releaseBeforeNextWrite(store: Row, id: string): void {
	const { manager, reservationRepository } = store;
	const { save, update } = manager;
	const { find } = reservationRepository;
	const release = () => {
		const row = store.reservations().find((candidate: Row) => candidate.id === id);

		Object.assign(row, { status: StockReservationStatus.RELEASED, releasedAt: AT });
	};

	reservationRepository.find = async (options: Row) => (await find(options)).map((row: Row) => ({ ...row }));
	manager.save = async (...args: unknown[]) => {
		release();

		return save(...args);
	};
	manager.update = async (...args: unknown[]) => {
		release();

		return update(...args);
	};
}

/**
 * Builds the reservation service over the real ledger engine and one in-memory datastore.
 *
 * @param options.quantity What the level holds at the fixture location.
 * @param options.reservedQuantity What it already holds for somebody else.
 * @param options.safetyStock The floor a new hold may not consume.
 * @param options.allowBackorder Whether the level's policy permits backordered holds.
 * @param options.backorderLimit The limit that policy states, when it states one.
 * @param options.seedLevel Whether the variant is stocked at all.
 * @param options.contention How a competing writer interferes with the ledger's compare-and-set.
 */
function reservationFixture(
	options: {
		quantity?: number;
		reservedQuantity?: number;
		safetyStock?: number;
		allowBackorder?: boolean;
		backorderLimit?: number | null;
		seedLevel?: boolean;
		contention?: IContention;
	} = {}
) {
	const tables: Record<string, Row[]> = {
		product: [{ id: PRODUCT, tenantId: TENANT, organizationId: ORG }],
		// The caller's own locations: a movement written for a request is refused at a location that is
		// not the request tenant's (review R2-01).
		warehouse: [{ id: WAREHOUSE, tenantId: TENANT, organizationId: ORG }],
		// Where a variant says which product it belongs to: the answer the ledger engine resolves a
		// first-time level from when a caller names no product, and the claim it checks a stated one
		// against when a caller names something else.
		product_variant: [{ id: VARIANT, productId: PRODUCT, tenantId: TENANT, organizationId: ORG }],
		warehouse_product: [],
		warehouse_product_variant: [],
		stock_movement: [],
		stock_reservation: []
	};
	const aggregate = {
		id: 'aggregate-1',
		tenantId: TENANT,
		organizationId: ORG,
		warehouseId: WAREHOUSE,
		productId: PRODUCT,
		quantity: options.quantity ?? 0,
		reservedQuantity: options.reservedQuantity ?? 0,
		version: 1
	};

	if (options.seedLevel !== false) {
		tables.warehouse_product.push(aggregate);
		tables.warehouse_product_variant.push({
			id: 'level-1',
			tenantId: TENANT,
			organizationId: ORG,
			warehouseProductId: aggregate.id,
			variantId: VARIANT,
			quantity: options.quantity ?? 0,
			reservedQuantity: options.reservedQuantity ?? 0,
			incomingQuantity: 0,
			safetyStock: options.safetyStock ?? 0,
			allowBackorder: options.allowBackorder ?? false,
			backorderLimit: options.backorderLimit ?? null,
			trackInventory: true,
			isUnlimited: false,
			version: 1
		});
	}

	const store = datastore(tables, { contention: options.contention });
	const stockLevelService = new StockLevelService(store.dataSource as never);
	const service = new StockReservationService(
		store.reservationRepository as never,
		{} as never,
		stockLevelService
	);
	const activeOf = (referenceId: string = CART) =>
		store
			.reservations()
			.filter((row) => row.referenceId === referenceId && row.status === StockReservationStatus.ACTIVE);

	return { service, store, tables, activeOf };
}

/** One hold request, so a case states only what it is about. */
const hold = (overrides: Row = {}) => ({
	variantId: VARIANT,
	productId: PRODUCT,
	warehouseId: WAREHOUSE,
	quantity: 2,
	referenceType: StockReservationReferenceType.CART,
	referenceId: CART,
	...overrides
});

/**
 * Seeds expired, `ACTIVE` holds straight into the store, without the ledger rows a real hold carries.
 *
 * Only for the expiry sweep's loop-control cases, which double `close` and never move a level: taking
 * hundreds of holds through `reserve` would only make those cases slow.
 *
 * @param fixture The fixture whose store receives the holds.
 * @param count How many holds to seed.
 * @param prefix The prefix of their ids, so a case can tell its groups apart.
 * @param expiresAt When they expired; the sweep reads oldest expiry first.
 */
function seedExpiredHolds(
	fixture: ReturnType<typeof reservationFixture>,
	count: number,
	prefix: string,
	expiresAt: Date
): void {
	for (let index = 0; index < count; index++) {
		fixture.tables.stock_reservation.push({
			id: `${prefix}-${String(index).padStart(4, '0')}`,
			variantId: VARIANT,
			warehouseId: WAREHOUSE,
			warehouseProductVariantId: 'level-1',
			quantity: 1,
			status: StockReservationStatus.ACTIVE,
			referenceType: StockReservationReferenceType.CART,
			referenceId: CART,
			expiresAt,
			tenantId: TENANT,
			organizationId: ORG
		});
	}
}

describe('StockReservationService — holding stock (doc 09 §5, INV-03)', () => {
	it('holds a quantity and records the ledger row that explains the level’s reserved quantity', async () => {
		const fixture = reservationFixture({ quantity: 10 });

		const reservation = await fixture.service.reserve(hold({ quantity: 2 }) as never);

		expect(reservation).toMatchObject({
			variantId: VARIANT,
			warehouseId: WAREHOUSE,
			warehouseProductVariantId: 'level-1',
			quantity: 2,
			status: StockReservationStatus.ACTIVE,
			referenceType: StockReservationReferenceType.CART,
			referenceId: CART,
			tenantId: TENANT,
			organizationId: ORG
		});
		// The units are still on hand: a hold is a reservation-only movement.
		expect(fixture.store.level()).toMatchObject({ quantity: 10, reservedQuantity: 2 });
		expect(fixture.store.ledger()).toHaveLength(1);
		expect(fixture.store.ledger()[0]).toMatchObject({
			type: StockMovementType.RESERVATION,
			quantity: 0,
			quantityBefore: 10,
			quantityAfter: 10,
			reservedBefore: 0,
			reservedAfter: 2,
			referenceType: 'CART',
			referenceId: CART
		});
		// INV-03: the level's reserved quantity is the sum of the ACTIVE holds.
		expect(Number(fixture.store.level().reservedQuantity)).toBe(2);
	});

	it('derives the expiry of a hold from the document it belongs to', async () => {
		// The TTLs are the documented defaults (doc 09 §5.5): a cart holds for half an hour, an order for
		// a week, a subscription billing run for three days. The clock is injected, so the window is the
		// service's and not the suite's.
		jest.useFakeTimers({ now: AT });

		try {
			const fixture = reservationFixture({ quantity: 100 });

			const cart = await fixture.service.reserve(hold({ referenceId: CART }) as never);
			const order = await fixture.service.reserve(
				hold({ referenceType: StockReservationReferenceType.ORDER, referenceId: ORDER }) as never
			);
			const subscription = await fixture.service.reserve(
				hold({
					referenceType: StockReservationReferenceType.SUBSCRIPTION,
					referenceId: 'subscription-1'
				}) as never
			);
			const stated = new Date(AT.getTime() + 5 * MINUTE);
			const explicit = await fixture.service.reserve(
				hold({ referenceId: 'order-2', expiresAt: stated }) as never
			);

			expect(new Date(cart.expiresAt).getTime() - AT.getTime()).toBe(30 * MINUTE);
			expect(new Date(order.expiresAt).getTime() - AT.getTime()).toBe(10080 * MINUTE);
			expect(new Date(subscription.expiresAt).getTime() - AT.getTime()).toBe(4320 * MINUTE);
			// A caller that states its own expiry is taken at its word.
			expect(new Date(explicit.expiresAt).getTime()).toBe(stated.getTime());
		} finally {
			jest.useRealTimers();
		}
	});

	it('refuses a hold that availability cannot cover, with the numbers that decided it', async () => {
		const fixture = reservationFixture({ quantity: 2 });

		await expect(fixture.service.reserve(hold({ quantity: 3 }) as never)).rejects.toMatchObject({
			response: { code: 'STOCK_INSUFFICIENT_AVAILABLE', details: { requested: 3, available: 2 } }
		});
		expect(fixture.store.reservations()).toEqual([]);
		expect(fixture.store.ledger()).toEqual([]);
		expect(fixture.store.level()).toMatchObject({ quantity: 2, reservedQuantity: 0, version: 1 });
	});

	it('counts the safety stock as unavailable to a new hold', async () => {
		// The safety stock is the floor a *new* demand may not consume (doc 09 §3.3), which is why it is
		// subtracted from what a hold may take and never from a hold that already exists.
		const fixture = reservationFixture({ quantity: 10, safetyStock: 4 });

		await expect(fixture.service.reserve(hold({ quantity: 7 }) as never)).rejects.toMatchObject({
			response: { code: 'STOCK_INSUFFICIENT_AVAILABLE', details: { requested: 7, available: 6 } }
		});

		const accepted = await fixture.service.reserve(hold({ quantity: 6 }) as never);

		expect(accepted.quantity).toBe(6);
		expect(fixture.store.level()).toMatchObject({ quantity: 10, reservedQuantity: 6, safetyStock: 4 });
	});

	it('re-checks the safety floor under the row lock, where a competing hold cannot overtake it', async () => {
		// The availability read happens before the transaction opens, so the numbers it decides on are
		// numbers a competing writer can move before the row lock is taken. Two carts asking for the last
		// two sellable units of a level holding ten against a floor of eight both read `available = 2` and
		// both pass that read. What stops the second one is the rule `reserve` asks the ledger engine to
		// evaluate under the lock (`respectSafetyStock`), against the values the lock protects.
		//
		// The pre-flight read is neutralised here, because it is exactly the check a race overtakes: what
		// is asserted is that the floor is still enforced afterwards, against the locked values.
		const fixture = reservationFixture({ quantity: 10, safetyStock: 8, reservedQuantity: 2 });
		const preflight = fixture.service as unknown as { assertAvailable: (...args: unknown[]) => void };
		const stubbed = jest.spyOn(preflight, 'assertAvailable').mockImplementation(() => undefined);

		try {
			await expect(fixture.service.reserve(hold({ quantity: 2 }) as never)).rejects.toMatchObject({
				response: { code: 'STOCK_INSUFFICIENT_AVAILABLE' }
			});
		} finally {
			stubbed.mockRestore();
		}

		// Nothing landed: the hold row and the movement are one write, so a refusal under the lock takes the
		// hold with it.
		expect(fixture.store.reservations()).toEqual([]);
		expect(fixture.store.ledger()).toEqual([]);
		expect(fixture.store.level()).toMatchObject({ reservedQuantity: 2, version: 1 });
	});

	it('accepts the hold that lands exactly on the safety floor', async () => {
		// The boundary the rule reads: `reserved <= quantity − safetyStock`. Ten on hand against a floor of
		// eight is two sellable units, and a hold for both of them is a hold the level can carry.
		const fixture = reservationFixture({ quantity: 10, safetyStock: 8 });

		const accepted = await fixture.service.reserve(hold({ quantity: 2 }) as never);

		expect(accepted).toMatchObject({ quantity: 2, status: StockReservationStatus.ACTIVE });
		expect(fixture.store.level()).toMatchObject({ quantity: 10, reservedQuantity: 2, safetyStock: 8 });
	});

	it('lets a backorder hold through the floor when the level’s own policy allows backorders', async () => {
		// The floor bounds a hold the level is expected to cover. A level whose policy permits a backorder
		// has said the opposite, and the backorder limit is the rule that bounds the hold instead.
		const fixture = reservationFixture({ quantity: 10, safetyStock: 8, allowBackorder: true });

		const accepted = await fixture.service.reserve(hold({ quantity: 6 }) as never);

		expect(accepted).toMatchObject({ quantity: 6, status: StockReservationStatus.ACTIVE });
		expect(fixture.store.level()).toMatchObject({ reservedQuantity: 6 });
	});

	it('refuses a hold of zero or a negative quantity', async () => {
		const fixture = reservationFixture({ quantity: 10 });

		for (const quantity of [0, -1]) {
			await expect(fixture.service.reserve(hold({ quantity }) as never)).rejects.toMatchObject({
				response: { code: 'STOCK_INVARIANT_VIOLATION', details: { requested: quantity } }
			});
		}
		expect(fixture.store.reservations()).toEqual([]);
		expect(fixture.store.ledger()).toEqual([]);
	});

	it('refuses a hold at a location where the variant has never been stocked', async () => {
		// Nothing on hand is not the same as "not stocked here", but neither can cover a hold: the variant
		// has to arrive before it can be held (doc 09 §5.2).
		const fixture = reservationFixture({ seedLevel: false });

		await expect(fixture.service.reserve(hold({ quantity: 1 }) as never)).rejects.toMatchObject({
			response: { code: 'STOCK_INSUFFICIENT_AVAILABLE', details: { requested: 1, available: 0 } }
		});
		expect(fixture.store.reservations()).toEqual([]);
		expect(fixture.store.ledger()).toEqual([]);
	});

	it('refuses a hold at a never-stocked location although the caller states allowBackorder: true (R2-02)', async () => {
		// There is no level at this location, so there is no policy that could permit a backorder, and a
		// caller cannot grant one itself: the GraphQL input used to carry `allowBackorder: true` here and
		// open a level holding nothing with the hold already past it, which REST (whose DTO has no such
		// member) refused. The level is opened by stock arriving, not by a demand for it.
		const fixture = reservationFixture({ seedLevel: false });

		await expect(
			fixture.service.reserve(hold({ quantity: 2, allowBackorder: true }) as never)
		).rejects.toMatchObject({
			response: { code: 'STOCK_INSUFFICIENT_AVAILABLE', details: { requested: 2, available: 0 } }
		});
		expect(fixture.tables.warehouse_product).toEqual([]);
		expect(fixture.store.reservations()).toEqual([]);
		expect(fixture.store.ledger()).toEqual([]);
	});

	// The hold row and the movement that explains it are one write: `reserve` creates the reservation
	// inside the transaction that moves the level (`stock-reservation.service.ts`, the
	// `manager.transaction(...)` that wraps the `manager.save(StockReservation, reservation)` and the
	// `applyMovement` call), so a ledger refusal takes the hold back with it. Here the level is
	// contended: a competing writer won the row between the availability read and the write, four
	// compare-and-set attempts were overtaken, and the engine refuses with `STOCK_CONFLICT`. The hold
	// must not survive that — a hold no movement accounts for breaks INV-03
	// (`reservedQuantity = Σ ACTIVE holds`) and leaves a phantom for the expiry sweep to trip over.
	it('leaves no hold behind when the ledger refuses the write', async () => {
		const fixture = reservationFixture({
			quantity: 10,
			allowBackorder: false,
			contention: { loseAttempts: 4, competingQuantityDelta: 0 }
		});

		await expect(fixture.service.reserve(hold({ quantity: 2 }) as never)).rejects.toMatchObject({
			response: { code: 'STOCK_CONFLICT' }
		});

		expect(fixture.store.reservations()).toEqual([]);
		expect(fixture.store.level()).toMatchObject({ reservedQuantity: 0 });
	});

	// The caller's `allowBackorder` may tighten the level's policy for this call, never widen it (review
	// R2-02): a `true` against a no-backorder level was an oversell — a million units held against ten —
	// reachable over GraphQL only. Both guards read the effective policy — the service's availability
	// check and the ledger engine's hold rule — so neither can be talked past it.
	it('does not let the caller widen a no-backorder level with allowBackorder: true (R2-02)', async () => {
		const fixture = reservationFixture({ quantity: 10, allowBackorder: false });

		await expect(
			fixture.service.reserve(hold({ quantity: 12, allowBackorder: true }) as never)
		).rejects.toMatchObject({ response: { code: 'STOCK_INSUFFICIENT_AVAILABLE' } });

		expect(fixture.store.reservations()).toEqual([]);
		expect(fixture.store.level()).toMatchObject({ quantity: 10, reservedQuantity: 0 });
	});

	it('grants a hold past on-hand when the level’s own policy allows it, and lets the caller tighten that', async () => {
		const fixture = reservationFixture({ quantity: 10, allowBackorder: true, backorderLimit: null });

		await expect(
			fixture.service.reserve(hold({ quantity: 12, allowBackorder: false }) as never)
		).rejects.toMatchObject({ response: { code: 'STOCK_INSUFFICIENT_AVAILABLE' } });
		expect(fixture.store.level()).toMatchObject({ quantity: 10, reservedQuantity: 0 });

		const accepted = await fixture.service.reserve(hold({ quantity: 12 }) as never);

		expect(accepted).toMatchObject({ quantity: 12, status: StockReservationStatus.ACTIVE });
		expect(fixture.store.level()).toMatchObject({ quantity: 10, reservedQuantity: 12 });
	});
});

describe('StockReservationService — releasing, expiring and re-pointing (INV-03, INV-18, P4.3, P4.7)', () => {
	it('releases a hold and returns the reserved quantity to what it was', async () => {
		const fixture = reservationFixture({ quantity: 10 });
		const reservation = await fixture.service.reserve(hold({ quantity: 3 }) as never);

		const released = await fixture.service.release(reservation.id, 'CART_ABANDONED');

		expect(released).toMatchObject({ status: StockReservationStatus.RELEASED });
		expect(released.releasedAt).toBeInstanceOf(Date);
		expect(fixture.store.level()).toMatchObject({ quantity: 10, reservedQuantity: 0 });
		expect(fixture.store.ledger().map((row) => row.type)).toEqual([
			StockMovementType.RESERVATION,
			StockMovementType.RELEASE
		]);
		expect(fixture.store.ledger()[1]).toMatchObject({
			quantity: 0,
			reservedBefore: 3,
			reservedAfter: 0,
			reason: 'CART_ABANDONED'
		});
		// INV-03 again, this time with nothing ACTIVE left: the two numbers agree.
		expect(fixture.store.level().reservedQuantity).toBe(0);
		expect(fixture.activeOf()).toEqual([]);
	});

	it('refuses to close a hold twice and writes no second release', async () => {
		// P4.7: a hold is consumed at most once. Releasing twice would give the reserved quantity back
		// twice, which is how a level ends up holding negative stock.
		const fixture = reservationFixture({ quantity: 10 });
		const reservation = await fixture.service.reserve(hold({ quantity: 3 }) as never);

		await fixture.service.release(reservation.id);

		await expect(fixture.service.release(reservation.id)).rejects.toMatchObject({
			response: {
				code: 'RESERVATION_ALREADY_CLOSED',
				details: { reservationId: reservation.id, status: StockReservationStatus.RELEASED }
			}
		});
		expect(fixture.store.ledger()).toHaveLength(2);
		expect(fixture.store.level()).toMatchObject({ reservedQuantity: 0 });
	});

	it.each(['release', 'consume'] as const)(
		'refuses to %s a hold another closer took between the read and the write, and moves nothing for it',
		async (verb) => {
			const fixture = reservationFixture({ quantity: 10 });
			const reservation = await fixture.service.reserve(hold({ quantity: 3 }) as never);
			const manager = fixture.service.typeOrmStockReservationRepository.manager as any;
			const read = manager.findOne;

			jest.spyOn(manager, 'findOne').mockImplementationOnce(async (...args: unknown[]) => {
				const asRead = { ...(await read(...args)) };

				(await read(...args)).status = StockReservationStatus.RELEASED;

				return asRead;
			});

			await expect(fixture.service[verb](reservation.id)).rejects.toMatchObject({
				response: { code: 'RESERVATION_ALREADY_CLOSED', details: { reservationId: reservation.id } }
			});
			expect(fixture.store.ledger()).toHaveLength(1);
		}
	);

	it('consumes a hold: the units leave and the hold closes with them, in one movement', async () => {
		// A consumption is not a release. A release gives the reserved quantity back and leaves the on-hand
		// quantity where it was; a consumption removes both in one movement, because writing it as a release
		// followed by a sale would leave a window where the units are unheld and still on the shelf — which
		// is exactly the window a hold exists to close.
		const fixture = reservationFixture({ quantity: 10 });
		const reservation = await fixture.service.reserve(hold({ quantity: 3 }) as never);

		expect(fixture.store.level()).toMatchObject({ quantity: 10, reservedQuantity: 3 });

		const consumed = await fixture.service.consume(reservation.id, 'FULFILLED');

		expect(consumed).toMatchObject({ status: StockReservationStatus.CONSUMED });
		expect(consumed.consumedAt).toBeInstanceOf(Date);
		expect(fixture.store.level()).toMatchObject({ quantity: 7, reservedQuantity: 0 });

		const movement = fixture.store.ledger()[fixture.store.ledger().length - 1];

		expect(movement).toMatchObject({
			type: StockMovementType.SALE,
			quantity: -3,
			quantityBefore: 10,
			quantityAfter: 7,
			reservedBefore: 3,
			reservedAfter: 0,
			reason: 'FULFILLED'
		});
		// INV-03 on the level the hold was counted against: the reserved quantity is the sum of the holds
		// that are still ACTIVE, and there are none.
		expect(fixture.activeOf()).toEqual([]);
	});

	it('refuses to consume a hold that is already closed, and removes nothing a second time', async () => {
		const fixture = reservationFixture({ quantity: 10 });
		const reservation = await fixture.service.reserve(hold({ quantity: 3 }) as never);

		await fixture.service.consume(reservation.id);

		await expect(fixture.service.consume(reservation.id)).rejects.toMatchObject({
			response: {
				code: 'RESERVATION_ALREADY_CLOSED',
				details: { reservationId: reservation.id, status: StockReservationStatus.CONSUMED }
			}
		});
		// One removal, not two: the guard runs inside the transaction that would write the second.
		expect(fixture.store.level()).toMatchObject({ quantity: 7, reservedQuantity: 0 });
		expect(fixture.store.ledger().filter((row) => row.type === StockMovementType.SALE)).toHaveLength(1);
	});

	it('refuses to close a hold that does not exist', async () => {
		const fixture = reservationFixture({ quantity: 10 });

		await expect(fixture.service.release('no-such-hold')).rejects.toMatchObject({
			response: { code: 'RESERVATION_NOT_FOUND', details: { reservationId: 'no-such-hold' } }
		});
		expect(fixture.store.ledger()).toEqual([]);
	});

	it('expires the holds whose instant has passed and leaves the ones that have not', async () => {
		jest.useFakeTimers({ now: AT });

		try {
			const fixture = reservationFixture({ quantity: 100 });

			await fixture.service.reserve(
				hold({ quantity: 1, referenceId: CART, expiresAt: new Date(AT.getTime() - MINUTE) }) as never
			);
			await fixture.service.reserve(
				hold({
					quantity: 2,
					referenceType: StockReservationReferenceType.ORDER,
					referenceId: ORDER,
					expiresAt: new Date(AT.getTime() - 1)
				}) as never
			);
			await fixture.service.reserve(
				hold({ quantity: 4, referenceId: 'order-2', expiresAt: new Date(AT.getTime() + MINUTE) }) as never
			);

			const swept = await fixture.service.releaseExpired();

			expect(swept).toMatchObject({ released: 2, batches: 1 });
			// The hold that has not expired is untouched, and the level's reserved quantity is exactly the
			// sum of what is still ACTIVE (INV-03).
			expect(fixture.store.level()).toMatchObject({ reservedQuantity: 4 });
			const stillActive = fixture.store
				.reservations()
				.filter((row) => row.status === StockReservationStatus.ACTIVE);

			expect(stillActive).toHaveLength(1);
			expect(stillActive[0]).toMatchObject({ quantity: 4, referenceId: 'order-2' });
			expect(
				fixture.store.reservations().filter((row) => row.status === StockReservationStatus.EXPIRED)
			).toHaveLength(2);
			expect(fixture.store.ledger().filter((row) => row.reason === 'EXPIRED')).toHaveLength(2);
		} finally {
			jest.useRealTimers();
		}
	});

	it('expires nothing on a second sweep of the same holds', async () => {
		jest.useFakeTimers({ now: AT });

		try {
			const fixture = reservationFixture({ quantity: 100 });

			await fixture.service.reserve(
				hold({ quantity: 2, expiresAt: new Date(AT.getTime() - MINUTE) }) as never
			);
			await fixture.service.releaseExpired();

			const again = await fixture.service.releaseExpired();

			// The state guard turns a second sweep into a no-op rather than a second release, so the two
			// workers of a distributed sweep cannot both give the same hold back.
			expect(again).toMatchObject({ released: 0, batches: 0 });
			expect(fixture.store.ledger()).toHaveLength(2);
			expect(fixture.store.level()).toMatchObject({ reservedQuantity: 0 });
		} finally {
			jest.useRealTimers();
		}
	});

	it('tries a hold it could not close once per sweep, so its budget is not spent re-reading it', async () => {
		// A hold that fails to close stays `ACTIVE` and expired, so a walk that stopped only on a short batch
		// would read the same rows again on every pass and spend its whole budget doing so, reporting
		// `released: 0` with nothing saying why. A hold the walk could not close is set aside for the rest of
		// the walk instead, so each hold is tried once and the walk ends when nothing untried is left.
		jest.useFakeTimers({ now: AT });

		try {
			const fixture = reservationFixture({ quantity: 100 });

			await fixture.service.reserve(hold({ quantity: 1, expiresAt: new Date(AT.getTime() - MINUTE) }) as never);
			await fixture.service.reserve(
				hold({ quantity: 1, referenceId: 'order-2', expiresAt: new Date(AT.getTime() - MINUTE) }) as never
			);

			const closer = fixture.service as unknown as { close: (...args: unknown[]) => Promise<unknown> };
			const refused = jest
				.spyOn(closer, 'close')
				.mockRejectedValue(new Error('the level could not take the release'));

			try {
				// One row per batch and a budget of five, so a walk that re-read a failed hold would try the
				// same row five times over: a full batch is never a short one.
				const swept = await fixture.service.releaseExpired(1, 5);

				expect(swept).toEqual({ released: 0, batches: 2 });
				expect(refused).toHaveBeenCalledTimes(2);
			} finally {
				refused.mockRestore();
			}

			// The holds are exactly as they were: a sweep that could close nothing has changed nothing, and
			// both are still expired and `ACTIVE`, so the next sweep tries them again.
			expect(
				fixture.store.reservations().filter((row) => row.status === StockReservationStatus.ACTIVE)
			).toHaveLength(2);
			expect(fixture.store.level()).toMatchObject({ reservedQuantity: 2 });
		} finally {
			jest.useRealTimers();
		}
	});

	it('releases a later expired hold although an earlier one cannot be closed', async () => {
		// The batch is read oldest expiry first, so a hold that keeps failing is at the head of every read.
		// Stopping on a batch that closed nothing would leave every expired hold behind it reserved, on every
		// sweep, for as long as that one hold kept failing. One hold per batch makes that the whole batch.
		jest.useFakeTimers({ now: AT });

		try {
			const fixture = reservationFixture({ quantity: 100 });
			const stuck = await fixture.service.reserve(
				hold({ quantity: 1, expiresAt: new Date(AT.getTime() - 2 * MINUTE) }) as never
			);
			const closable = await fixture.service.reserve(
				hold({ quantity: 1, referenceId: 'order-2', expiresAt: new Date(AT.getTime() - MINUTE) }) as never
			);

			const closer = fixture.service as unknown as { close: (...args: unknown[]) => Promise<unknown> };
			const realClose = closer.close.bind(fixture.service);
			const refused = jest
				.spyOn(closer, 'close')
				.mockImplementation((id: unknown, ...rest: unknown[]) =>
					id === stuck.id
						? Promise.reject(new Error('the level could not take the release'))
						: realClose(id, ...rest)
				);

			try {
				const swept = await fixture.service.releaseExpired(1, 5);

				expect(swept).toEqual({ released: 1, batches: 2 });
			} finally {
				refused.mockRestore();
			}

			const statusOf = (id: unknown) => fixture.store.reservations().find((row) => row.id === id)?.status;

			expect(statusOf(stuck.id)).toBe(StockReservationStatus.ACTIVE);
			expect(statusOf(closable.id)).toBe(StockReservationStatus.EXPIRED);
			// INV-03: the level still holds exactly what the one `ACTIVE` hold holds.
			expect(fixture.store.level()).toMatchObject({ reservedQuantity: 1 });
		} finally {
			jest.useRealTimers();
		}
	});

	it('stops a sweep that has set the limit of holds aside, and leaves them to the next sweep', async () => {
		// The set-aside holds are bound into every later read, and a walk that cannot close this many is
		// failing systematically rather than on one bad row: it stops instead of walking on. A hundred holds
		// per batch and a budget of ten, so a walk without the limit would go on to read the rest.
		jest.useFakeTimers({ now: AT });

		try {
			const fixture = reservationFixture({ quantity: 100 });
			const total = EXPIRY_SWEEP_SKIP_LIMIT + 100;

			seedExpiredHolds(fixture, total, 'failing', new Date(AT.getTime() - MINUTE));

			const closer = fixture.service as unknown as { close: (...args: unknown[]) => Promise<unknown> };
			const refused = jest
				.spyOn(closer, 'close')
				.mockRejectedValue(new Error('the level could not take the release'));

			try {
				const swept = await fixture.service.releaseExpired(100, 10);

				expect(swept).toEqual({ released: 0, batches: EXPIRY_SWEEP_SKIP_LIMIT / 100 });
				expect(refused).toHaveBeenCalledTimes(EXPIRY_SWEEP_SKIP_LIMIT);
			} finally {
				refused.mockRestore();
			}

			// Every hold is still `ACTIVE` and expired, so the next sweep reads all of them again — the ones
			// this walk set aside as well as the ones it never reached.
			const expire = jest.spyOn(closer, 'close').mockImplementation(async (id: unknown) => {
				const row = fixture.store.reservations().find((candidate) => candidate.id === id);

				row.status = StockReservationStatus.EXPIRED;

				return row;
			});

			try {
				const next = await fixture.service.releaseExpired(100, 10);

				expect(next).toEqual({ released: total, batches: total / 100 });
				expect(
					fixture.store.reservations().filter((row) => row.status === StockReservationStatus.ACTIVE)
				).toEqual([]);
			} finally {
				expire.mockRestore();
			}
		} finally {
			jest.useRealTimers();
		}
	});

	it('does not count a hold another sweep closed first as set aside, so overlapping sweeps keep going', async () => {
		// Two sweeps running at once read overlapping batches, and the one that loses a row is refused with
		// `RESERVATION_ALREADY_CLOSED`. That hold is handled — it is no longer `ACTIVE`, so no later read
		// returns it — and counting it toward the limit would stop a sweep that is making progress, with
		// expired holds still behind it. The limit's worth of lost rows comes first here, then a batch this
		// sweep can close.
		jest.useFakeTimers({ now: AT });

		try {
			const fixture = reservationFixture({ quantity: 100 });

			seedExpiredHolds(fixture, EXPIRY_SWEEP_SKIP_LIMIT, 'lost', new Date(AT.getTime() - 2 * MINUTE));
			seedExpiredHolds(fixture, 100, 'closable', new Date(AT.getTime() - MINUTE));

			const closer = fixture.service as unknown as { close: (...args: unknown[]) => Promise<unknown> };
			const overlapping = jest.spyOn(closer, 'close').mockImplementation(async (id: unknown) => {
				const row = fixture.store.reservations().find((candidate) => candidate.id === id);

				row.status = StockReservationStatus.EXPIRED;

				if (String(id).startsWith('lost-')) {
					// The other sweep closed it between this sweep's read and its write.
					throw inventoryError(
						InventoryErrorCode.RESERVATION_ALREADY_CLOSED,
						'The reservation is already EXPIRED and can only be closed once.',
						{ details: { reservationId: id, status: StockReservationStatus.EXPIRED } }
					);
				}

				return row;
			});
			const warn = jest.spyOn((fixture.service as unknown as { logger: { warn: () => void } }).logger, 'warn');

			try {
				const swept = await fixture.service.releaseExpired(100, 10);

				// Five batches lost to the other sweep and one closed by this one: the walk went on past them.
				expect(swept).toEqual({ released: 100, batches: EXPIRY_SWEEP_SKIP_LIMIT / 100 + 1 });
				// Nothing was set aside, so nothing is reported as left for the next sweep.
				expect(warn).not.toHaveBeenCalled();
			} finally {
				overlapping.mockRestore();
				warn.mockRestore();
			}

			expect(
				fixture.store.reservations().filter((row) => row.status === StockReservationStatus.ACTIVE)
			).toEqual([]);
		} finally {
			jest.useRealTimers();
		}
	});

	it('re-points holds from a cart to an order without changing their quantities (INV-18)', async () => {
		const fixture = reservationFixture({ quantity: 10 });

		await fixture.service.reserve(hold({ quantity: 2, lineId: 'cart-line-1' }) as never);
		await fixture.service.reserve(hold({ quantity: 3, lineId: 'cart-line-2' }) as never);
		const levelBefore = { ...fixture.store.level() };

		const moved = await fixture.service.reassign(
			{ referenceType: StockReservationReferenceType.CART, referenceId: CART },
			{ referenceType: StockReservationReferenceType.ORDER, referenceId: ORDER },
			{ 'cart-line-1': 'order-line-1' }
		);

		expect(moved).toBe(2);
		expect(fixture.activeOf(ORDER)).toHaveLength(2);
		expect(fixture.store.reservations().map((row) => row.referenceType)).toEqual(['ORDER', 'ORDER']);
		expect(fixture.store.reservations().map((row) => row.lineId)).toEqual(['order-line-1', 'cart-line-2']);
		// Nothing about the stock moved with the re-point: the same units are held, by another document.
		expect(fixture.store.level()).toMatchObject({
			quantity: levelBefore.quantity,
			reservedQuantity: levelBefore.reservedQuantity,
			version: levelBefore.version
		});
		expect(fixture.store.ledger()).toHaveLength(2);
		expect(fixture.store.level()).toMatchObject({ reservedQuantity: 5 });
	});

	it('re-points the active holds only, leaving a closed one where it was', async () => {
		const fixture = reservationFixture({ quantity: 10 });
		const released = await fixture.service.reserve(hold({ quantity: 1, lineId: 'cart-line-1' }) as never);
		await fixture.service.reserve(hold({ quantity: 2, lineId: 'cart-line-2' }) as never);
		await fixture.service.release(released.id);

		const moved = await fixture.service.reassign(
			{ referenceType: StockReservationReferenceType.CART, referenceId: CART },
			{ referenceType: StockReservationReferenceType.ORDER, referenceId: ORDER }
		);

		expect(moved).toBe(1);
		expect(fixture.store.reservations().map((row) => [row.referenceId, row.status])).toEqual([
			[CART, StockReservationStatus.RELEASED],
			[ORDER, StockReservationStatus.ACTIVE]
		]);
	});

	it('leaves a hold closed by another call closed when the holds are re-pointed', async () => {
		const fixture = reservationFixture({ quantity: 10 });
		const released = await fixture.service.reserve(hold({ quantity: 1, lineId: 'cart-line-1' }) as never);
		await fixture.service.reserve(hold({ quantity: 2, lineId: 'cart-line-2' }) as never);
		releaseBeforeNextWrite(fixture.store, released.id);

		const moved = await fixture.service.reassign(
			{ referenceType: StockReservationReferenceType.CART, referenceId: CART },
			{ referenceType: StockReservationReferenceType.ORDER, referenceId: ORDER }
		);

		expect(moved).toBe(1);
		expect(fixture.store.reservations().map((row) => [row.referenceId, row.status])).toEqual([
			[CART, StockReservationStatus.RELEASED],
			[ORDER, StockReservationStatus.ACTIVE]
		]);
	});

	it('leaves a hold closed by another call closed when the expiry is pushed', async () => {
		const fixture = reservationFixture({ quantity: 10 });
		const released = await fixture.service.reserve(hold({ quantity: 1 }) as never);
		await fixture.service.reserve(hold({ quantity: 2 }) as never);
		const expiry = new Date(AT.getTime() + 60 * MINUTE);
		releaseBeforeNextWrite(fixture.store, released.id);

		const extended = await fixture.service.extend(StockReservationReferenceType.CART, CART, expiry);

		expect(extended).toBe(1);
		const [closed, active] = fixture.store.reservations();
		expect(closed.status).toBe(StockReservationStatus.RELEASED);
		expect(closed.expiresAt).not.toEqual(expiry);
		expect(active).toMatchObject({ status: StockReservationStatus.ACTIVE, expiresAt: expiry });
	});

	it('pushes the expiry of the active holds of one document only', async () => {
		jest.useFakeTimers({ now: AT });

		try {
			const fixture = reservationFixture({ quantity: 100 });
			const closed = await fixture.service.reserve(
				hold({ quantity: 1, referenceType: StockReservationReferenceType.ORDER, referenceId: ORDER }) as never
			);
			await fixture.service.reserve(
				hold({ quantity: 1, referenceType: StockReservationReferenceType.ORDER, referenceId: ORDER }) as never
			);
			const other = await fixture.service.reserve(
				hold({ quantity: 1, referenceType: StockReservationReferenceType.CART, referenceId: CART }) as never
			);
			await fixture.service.release(closed.id);

			const extended = await fixture.service.extend(
				StockReservationReferenceType.ORDER,
				ORDER,
				new Date(AT.getTime() + 60 * MINUTE)
			);

			expect(extended).toBe(1);
			const [released, active, cart] = fixture.store.reservations();
			expect(new Date(released.expiresAt).getTime()).toBe(closed.expiresAt.getTime());
			expect(new Date(active.expiresAt).getTime()).toBe(AT.getTime() + 60 * MINUTE);
			expect(new Date(cart.expiresAt).getTime()).toBe(other.expiresAt.getTime());
		} finally {
			jest.useRealTimers();
		}
	});

	it('keeps the level’s reserved quantity equal to the sum of the active holds over a mixed sequence', async () => {
		// P4.3, the property the reconciliation re-derives the level from: whatever mixture of holds and
		// releases happened, the level equals the ACTIVE rows and the ledger explains the difference.
		const fixture = reservationFixture({ quantity: 20 });

		const first = await fixture.service.reserve(hold({ quantity: 3, referenceId: CART }) as never);
		await fixture.service.reserve(hold({ quantity: 2, referenceId: CART }) as never);
		await fixture.service.reserve(
			hold({ quantity: 4, referenceType: StockReservationReferenceType.ORDER, referenceId: ORDER }) as never
		);
		await fixture.service.release(first.id);
		await fixture.service.reserve(hold({ quantity: 1, referenceId: CART }) as never);

		const activeSum = fixture
			.store.reservations()
			.filter((row) => row.status === StockReservationStatus.ACTIVE)
			.reduce((sum, row) => sum + Number(row.quantity), 0);

		expect(activeSum).toBe(7);
		expect(Number(fixture.store.level().reservedQuantity)).toBe(activeSum);
		// The on-hand quantity never moved: holds are holds.
		expect(fixture.store.level()).toMatchObject({ quantity: 20 });
		// And the reserved side of the ledger is the reserved side of the level.
		expect(
			fixture.store.ledger().reduce((sum, row) => sum + Number(row.reservedAfter - row.reservedBefore), 0)
		).toBe(activeSum);
	});

	it('sums the active holds of a level, which is what the reconciliation re-derives from', async () => {
		const fixture = reservationFixture({ quantity: 10 });

		const first = await fixture.service.reserve(hold({ quantity: 2 }) as never);
		await fixture.service.reserve(hold({ quantity: 3 }) as never);
		await fixture.service.release(first.id);

		expect(await fixture.service.sumActiveForLevel(VARIANT, WAREHOUSE)).toBe(3);
		// A hold of another location is not this level's, and a released one is not a hold.
		expect(await fixture.service.sumActiveForLevel(VARIANT, 'another-location')).toBe(0);
	});
});



/**
 * `POST /stock-reservations/:id` reaches the generic update (handover 2026-09-20 §7.65 item 23 (a)).
 *
 * Its DTO is the create DTO made partial, so it validates `quantity`, `status`, `warehouseId` and `variantId`, and
 * the generic update wrote them onto a live hold with no level write and no movement. The route and its DTO are
 * unchanged; the service refuses the change to what the level counts the hold by, and keeps every other member
 * writable.
 */
describe('StockReservationService — an update cannot move what the level counts a hold by (INV-03)', () => {
	/** The generic update the route reached before the guard, called past it, for the control. */
	const genericUpdate = (service: StockReservationService, id: string, patch: Record<string, unknown>) =>
		(Object.getPrototypeOf(StockReservationService.prototype) as { update: Function }).update.call(service, id, patch);

	it('control: the generic update rewrote a live hold’s quantity while the level went on counting the old one', async () => {
		const fixture = reservationFixture({ quantity: 10 });
		const held = await fixture.service.reserve(hold({ quantity: 2 }) as never);

		await genericUpdate(fixture.service, held.id, { quantity: 7 });

		// The hole: the hold now says 7, the level still reserves 2, and no movement explains the difference.
		expect(fixture.store.reservations()[0]).toMatchObject({ quantity: 7 });
		expect(Number(fixture.store.level().reservedQuantity)).toBe(2);
		expect(fixture.store.ledger()).toHaveLength(1);
	});

	it.each([
		['the quantity', { quantity: 7 }, ['quantity']],
		['the status', { status: StockReservationStatus.RELEASED }, ['status']],
		['the location', { warehouseId: '00000000-0000-4000-8000-0000000000ff' }, ['warehouseId']],
		['the variant', { variantId: '00000000-0000-4000-8000-0000000000fe' }, ['variantId']],
		['several at once', { quantity: 1, status: StockReservationStatus.CONSUMED }, ['quantity', 'status']]
	])('refuses a change to %s, and writes nothing', async (_label, patch, fields) => {
		const fixture = reservationFixture({ quantity: 10 });
		const held = await fixture.service.reserve(hold({ quantity: 2 }) as never);
		const before = { ...fixture.store.reservations()[0] };

		await expect(fixture.service.update(held.id, patch as never)).rejects.toMatchObject({
			status: 409,
			response: { code: 'STOCK_INVARIANT_VIOLATION', details: { invariant: 'INV-03', reservationId: held.id, fields } }
		});

		expect(fixture.store.reservations()[0]).toEqual(before);
		expect(Number(fixture.store.level().reservedQuantity)).toBe(2);
		expect(fixture.store.ledger()).toHaveLength(1);
	});

	it('still changes the descriptive members, and accepts the counted ones restated as they are', async () => {
		const fixture = reservationFixture({ quantity: 10 });
		const held = await fixture.service.reserve(hold({ quantity: 2 }) as never);
		const expiresAt = new Date('2026-02-01T00:00:00.000Z');

		// A client that sends the hold back whole: the counted members restate the row (the quantity as the
		// numeric column reads back, as text), and only the expiry and the backorder flag change.
		await fixture.service.update(held.id, {
			quantity: '2.000000',
			status: StockReservationStatus.ACTIVE,
			warehouseId: WAREHOUSE,
			variantId: VARIANT,
			expiresAt,
			isBackorder: true
		} as never);

		expect(fixture.store.reservations()[0]).toMatchObject({ expiresAt, isBackorder: true, status: StockReservationStatus.ACTIVE });
		expect(Number(fixture.store.reservations()[0].quantity)).toBe(2);
		expect(Number(fixture.store.level().reservedQuantity)).toBe(2);
	});

	it('leaves the domain writers free to move the hold: a release still closes it and gives the units back', async () => {
		const fixture = reservationFixture({ quantity: 10 });
		const held = await fixture.service.reserve(hold({ quantity: 2 }) as never);

		await fixture.service.release(held.id, 'customer left');

		expect(fixture.store.reservations()[0]).toMatchObject({ status: StockReservationStatus.RELEASED });
		expect(Number(fixture.store.level().reservedQuantity)).toBe(0);
	});
});
