/**
 * The single write path into stock.
 *
 * Exactly one method changes a quantity or a reservation, and it does four things inside one
 * transaction: it resolves the level row, locks it, validates the domain invariants against the
 * locked values, and writes one append-only ledger row beside the level update. The level tables are
 * a cache of the ledger, so the two can never be written apart — which is what makes reconciliation
 * a comparison the engine can act on rather than a repair of two numbers that were written apart.
 *
 * Concurrency is handled at the row: Postgres and MySQL take a `SELECT ... FOR UPDATE` on the level
 * row, SQLite relies on its single writer, and the update itself is a compare-and-set on the
 * optimistic-lock counter so a lost update is detected instead of silently overwriting. A contention
 * loss is retried three times with increasing backoff and then refused with `STOCK_CONFLICT`.
 */
import { HttpException, HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { ID, IPagination } from '@gauzy/contracts';
import { DatabaseTypeEnum } from '@gauzy/config';
import {
	prepareSQLQuery,
	Product,
	ProductVariant,
	quoteIdentifier,
	RequestContext,
	WarehouseProduct,
	WarehouseProductVariant,
	commitVersionedUpdate,
	versionExpectationOf
} from '@gauzy/core';
import { StockMovement } from './../stock-movement/stock-movement.entity';
import { StockMovementReferenceType, StockMovementType, StockReasonCode } from './../inventory.enums';
import { InventoryErrorCode, invariantViolation, inventoryError } from './../inventory.errors';
import {
	IStockMovementContext,
	IStockMovementHook,
	IStockNegativePolicy,
	IStockPeriodGuard,
	STOCK_MOVEMENT_HOOKS,
	STOCK_NEGATIVE_POLICY,
	STOCK_PERIOD_GUARD
} from './../inventory.ports';
import { assertLocationInScope, IInventoryScope, narrowLevelReadToTenant, requestTenantScope } from './../inventory.scope';
import {
	IAppliedMovement,
	IStockAvailability,
	IStockLevelCorrection,
	IStockMovementInput,
	IStockReconciliation,
	IStockReconciliationFilter,
	STOCK_LEVEL_VERSION_TARGET
} from './stock-level.types';

/** Retry schedule of the compare-and-set on a contended level row, in milliseconds. */
const RETRY_BACKOFF_MS = [20, 60, 180];

/** Default time a caller waits for the level row lock before the write is refused. */
const DEFAULT_LOCK_TIMEOUT_MS = 5000;

/**
 * The reservation-only types: they move units between available and reserved and never change the
 * on-hand quantity (doc 09 §4.5 — a hold is not a sale). Every other type may change it.
 *
 * `applyMovement` refuses one of these that states a non-zero `quantityDelta`, which is what makes the
 * quantity rule "satisfied by construction" for them in `assertInvariants`.
 */
const RESERVATION_ONLY_TYPES: StockMovementType[] = [
	StockMovementType.RESERVATION,
	StockMovementType.RELEASE
];

/**
 * The version a request accepted, as the kernel states it.
 *
 * `versionExpectationOf` answers with the kernel's own shape; the two members are restated here
 * because that interface is not part of the package's public surface and this engine reads nothing
 * else from it — whether the caller accepted any existing version, and which versions it named.
 */
type TVersionExpectation = { wildcard: boolean; versions: number[]; target?: string };

/**
 * The version the current request accepted, when it accepted one.
 *
 * A versioned route leaves what the caller stated on the request, and the write reads it from there
 * rather than parsing the header again, so the value the guard validated is the value the `UPDATE` is
 * predicated on. A request that carries none — a route that did not opt in, a worker, a seed — states
 * no precondition, and the engine's own compare-and-set remains its guarantee. `versionExpectationOf`
 * is the kernel's reader and refuses a request that states nothing, which is exactly the case this
 * treats as "the caller accepted no version".
 *
 * 🛑 **Only a version stated for the level is the level's.** A request reaches this engine from
 * routes whose version belongs to a record of their own — receiving a return writes the return under
 * the version its caller read and posts the goods through here — and reading that version as the
 * level's predicated the level row on a number it never held. The return at version 2 met a level at
 * version 1 and was refused `409 { expectedVersion: 2, actualVersion: 1 }` on every attempt, the
 * compensation then moved the return on to 3, and no client on either surface could receive a return.
 * The same was true of every versioned route in another package that holds, releases or moves stock.
 * So the version is honoured only when the route declared `STOCK_LEVEL_VERSION_TARGET`; any other is
 * the route's own, and the engine's compare-and-set on the version it read stays the guarantee.
 *
 * @returns The accepted version, or undefined when the caller accepted none for a level.
 */
function acceptedVersionExpectation(): TVersionExpectation | undefined {
	const request = RequestContext.currentRequest();

	if (!request) {
		return undefined;
	}

	let expectation: TVersionExpectation;

	try {
		expectation = versionExpectationOf(request) as TVersionExpectation;
	} catch {
		return undefined;
	}

	return expectation?.target === STOCK_LEVEL_VERSION_TARGET ? expectation : undefined;
}

/**
 * The movement input as the engine reads it.
 *
 * The movement contract carries the change, its cause and the document that cites it. A caller may
 * state two things more, and both qualify the caller’s intent for one movement rather than the
 * movement itself, which is why they are read from the input rather than declared on it.
 *
 * `allowBackorder` is the backorder policy it wants applied to *this* call, which is how the
 * reservation contract’s per-call override reaches the rule that evaluates a hold; it is honoured in
 * place of the level’s column only when stated.
 *
 * `respectSafetyStock` says that this movement is a **new demand on availability**, so the unsellable
 * buffer is a floor it may not consume. It exists because the buffer is not part of the invariant the
 * engine checks for every movement — `reservedAfter <= quantityAfter` says nothing about a floor — and
 * a hold that was only measured against availability *before* the row lock was taken could be
 * overtaken between the two. Two holds for the last two sellable units of a level holding ten against
 * a floor of eight both read `available = 2`, both passed, and both committed, because the only rule
 * that ran under the lock asked whether four holds fit inside ten. A caller that states this has the
 * rule evaluated where every other invariant is evaluated: against the values read under the lock.
 */
type TStockMovementInput = IStockMovementInput & { allowBackorder?: boolean; respectSafetyStock?: boolean };

/**
 * A level row as a reconciliation reads it.
 *
 * The location of a level is a column of the aggregate it hangs from, so the row carries it under the
 * join’s own name — `warehouseId` — with the prefixed spelling the platform’s query builders fall back
 * to when a joined column is named apart from the root entity.
 */
type TReconcilableLevel = WarehouseProductVariant & { warehouseId?: ID; __aggregate_warehouseId?: ID };

/** What a movement makes of a level: both quantities, before and after. */
type TLevelChange = Pick<
	IStockMovementContext,
	'quantityBefore' | 'quantityAfter' | 'reservedBefore' | 'reservedAfter'
>;

/**
 * The single write path into stock, and the reads that answer from it.
 *
 * The atomicity this engine owes the domain — one ledger row, one level update and one aggregate
 * delta inside one transaction, under a row lock, with the reservation guard evaluated against the
 * locked values — is expressed once, against the platform’s relational connection. Writing it twice,
 * once per ORM, is how the two copies would drift and how one installation would end up with a weaker
 * guard than another; the entity repositories serve the read paths and entity loading, and every
 * quantity change funnels through here.
 *
 * The reads it serves are the availability lookups and the reconciliation, which is why a stock level
 * is a resource of its own over REST and over GraphQL rather than a number reached through whatever
 * document last moved it.
 */
@Injectable()
export class StockLevelService {
	private readonly logger = new Logger(StockLevelService.name);

	constructor(
		@InjectDataSource() private readonly dataSource: DataSource,
		@Optional()
		@Inject(STOCK_MOVEMENT_HOOKS)
		private readonly movementHooks?: readonly IStockMovementHook[],
		@Optional()
		@Inject(STOCK_NEGATIVE_POLICY)
		private readonly negativePolicy?: IStockNegativePolicy,
		@Optional()
		@Inject(STOCK_PERIOD_GUARD)
		private readonly periodGuard?: IStockPeriodGuard
	) {
		// One hook bound without its array would be skipped in silence, so the process does not start with it.
		if (movementHooks && !Array.isArray(movementHooks)) {
			throw new Error('STOCK_MOVEMENT_HOOKS must be bound to an array of hooks.');
		}
	}

	/**
	 * Writes exactly one ledger row and updates the level row in a single transaction.
	 *
	 * The movement belongs to the caller’s unit of work whenever the caller has one. A document that
	 * writes a movement — a dispatch, a receipt, a manual correction, a cycle count, a hold — writes it
	 * beside its own row, and the two are one write or neither: passing the transaction the caller is
	 * already inside is what makes a failure after the movement take the movement back with it. Opening
	 * a second transaction here instead would commit the movement on its own connection, and the
	 * caller’s rollback would then leave a ledger row and a level that no document explains.
	 *
	 * A caller with no transaction of its own gets one: the engine is usable on its own, and the
	 * atomicity it owes — one ledger row, one level update and one aggregate delta together — is then
	 * its own to provide.
	 *
	 * Other packages take part through the ports of `inventory.ports`: the period guard, the negative stock
	 * policy and the movement hooks all run inside this transaction, on its manager, so one that refuses
	 * takes the level and the ledger row back with it. With none of them bound the movement is written
	 * exactly as it is without them.
	 *
	 * @param input the signed delta, its cause and the document that carries it.
	 * @param manager the transaction to join, when the caller is already inside one.
	 * @param expectation the version the request accepted, when it accepted one. The default is what the
	 * current request carries, which is how a versioned route reaches this engine without every caller
	 * between the two having to pass it down by hand.
	 * @returns the persisted movement and the level state it produced, at the version it produced it.
	 */
	public async applyMovement(
		input: IStockMovementInput,
		manager?: EntityManager,
		expectation: TVersionExpectation | undefined = acceptedVersionExpectation()
	): Promise<IAppliedMovement> {
		const movement = input as TStockMovementInput;
		const quantityDelta = Number(movement.quantityDelta ?? 0);
		const reservedDelta = Number(movement.reservedDelta ?? 0);

		if (!Number.isFinite(quantityDelta) || !Number.isFinite(reservedDelta)) {
			throw inventoryError(InventoryErrorCode.INVARIANT_VIOLATION, 'A movement delta must be a finite number.', {
				badRequest: true
			});
		}
		if (RESERVATION_ONLY_TYPES.includes(movement.type) && quantityDelta !== 0) {
			// The ledger port accepts any kind with a quantity, and the kind is a caller's statement: a
			// RESERVATION that moved the on-hand quantity would take units off the shelf before they were
			// picked, and a RELEASE that did would put back units that never left. Refused as a malformed
			// movement, before anything is locked or written.
			throw inventoryError(
				InventoryErrorCode.INVARIANT_VIOLATION,
				`A ${movement.type} movement moves units between available and reserved and never changes the on-hand quantity.`,
				{ badRequest: true, details: { type: movement.type, quantityDelta } }
			);
		}
		if (!movement.referenceType || !movement.referenceId) {
			throw invariantViolation(
				'INV-12',
				'Every quantity change must name the document that caused it.',
				{ referenceType: movement.referenceType, referenceId: movement.referenceId }
			);
		}

		if (manager) {
			return await this.applyOn(manager, movement, quantityDelta, reservedDelta, expectation);
		}

		return await this.dataSource.transaction(
			async (transactional: EntityManager) =>
				await this.applyOn(transactional, movement, quantityDelta, reservedDelta, expectation)
		);
	}

	/**
	 * Applies one movement inside a transaction that is already open.
	 *
	 * The level row is resolved and locked first, so every invariant the write is measured against is
	 * read under the lock rather than before it.
	 *
	 * @param manager the open transaction.
	 * @param movement the movement as the engine reads it.
	 * @param quantityDelta the signed change to the on-hand quantity.
	 * @param reservedDelta the signed change to the held quantity.
	 * @param expectation the version the request accepted, when it accepted one.
	 * @returns the persisted movement and the level state it produced.
	 */
	private async applyOn(
		manager: EntityManager,
		movement: TStockMovementInput,
		quantityDelta: number,
		reservedDelta: number,
		expectation?: TVersionExpectation
	): Promise<IAppliedMovement> {
		const level = await this.resolveLevel(manager, movement);
		await this.lockLevelRow(manager, level.id, movement.lockTimeoutMs);

		return await this.applyWithRetry(manager, level.id, movement, quantityDelta, reservedDelta, expectation);
	}

	/**
	 * Derives the availability of one level row.
	 *
	 * Availability is never stored: a stored `availableQuantity` would be a third source of truth for
	 * one number and could drift from the two columns it is computed from.
	 */
	public toAvailability(level: WarehouseProductVariant, warehouseId: ID): IStockAvailability {
		const quantity = Number(level.quantity ?? 0);
		const reservedQuantity = Number(level.reservedQuantity ?? 0);
		const safetyStock = Number(level.safetyStock ?? 0);
		return {
			levelId: level.id,
			warehouseId,
			variantId: level.variantId,
			version: this.readVersion(level),
			quantity,
			reservedQuantity,
			safetyStock,
			availableQuantity: quantity - reservedQuantity - safetyStock,
			incomingQuantity: Number(level.incomingQuantity ?? 0),
			isUnlimited: !!level.isUnlimited,
			allowBackorder: !!level.allowBackorder,
			backorderLimit: level.backorderLimit === null || level.backorderLimit === undefined
				? undefined
				: Number(level.backorderLimit)
		};
	}

	/**
	 * Reads the levels of a location, of a variant, or of a location and a variant.
	 *
	 * The location of a level row is reached through its product-level aggregate, which is why the
	 * query joins rather than filtering a column that does not exist on the level table. The rows are
	 * the caller’s own: a level of another tenant is not a level this caller may read, which is why the
	 * read is scoped to the tenant the request runs in.
	 *
	 * This is the route's read: it answers a list and fixes its own ceiling. A caller that pages reads
	 * {@link listLevels}, which is the same read with a window and a count beside it.
	 */
	public async findLevels(filter: {
		warehouseId?: ID;
		variantId?: ID;
		take?: number;
		skip?: number;
		withDeleted?: boolean;
	}): Promise<IStockAvailability[]> {
		const take = filter.take ?? 100;

		// A window of no rows is answered without a read, for the reasons `listLevels` gives: `?take=0` is a
		// request for nothing, and `?take=-1` is a limit SQLite reads as no limit at all.
		if (take <= 0) {
			return [];
		}

		const query = this.levelReadOf(filter);

		// No count here: this read answers a list, and counting the set it was cut from is a query the caller
		// never reads the answer to.
		const rows = await query
			.orderBy('level.id', 'ASC')
			.offset(Math.max(filter.skip ?? 0, 0))
			.limit(take)
			.getMany();

		return this.toAvailabilities(rows as any[]);
	}

	/**
	 * One page of the levels a filter selects, with how many it selects.
	 *
	 * The order is the row's identity and nothing else. A page cut from a set the store may answer in any order
	 * is a page a cursor cannot resume: the next read is free to return the rows in another arrangement, so a
	 * client walking the cursor sees some levels twice and others never. The order is therefore stated rather
	 * than left to the planner, and the count is taken on the same predicate the page was, so `totalCount`
	 * describes the set the filters select rather than the rows that happened to fit.
	 *
	 * **A window of no rows is answered with the count alone, and never reaches the builder's `limit`.**
	 * `resolveConnectionWindow` asks for one — a backward walk from the first row, `last: n, before: <offset
	 * 0>`, has nothing before its anchor — and a zero limit is only as safe as the builder that writes it: one
	 * that tests its limit for truthiness writes no `LIMIT` at all, which turns "no rows" into every level the
	 * filters select (still the caller's own tenant, but an unbounded read under a window that asked for
	 * nothing), and a negative limit is "no limit" on SQLite and an error on Postgres and MySQL. The kernel's
	 * `findAll` answers `take: 0` the same way — an empty page and the total, which the connection still
	 * reports — so this field and the connections built on `findAll` agree on what the window means.
	 */
	public async listLevels(filter: {
		warehouseId?: ID;
		variantId?: ID;
		skip?: number;
		take?: number;
		withDeleted?: boolean;
	}): Promise<IPagination<IStockAvailability>> {
		const query = this.levelReadOf(filter);
		const take = filter.take ?? 100;

		if (take <= 0) {
			return { items: [], total: await query.getCount() };
		}

		// The count is taken from the same builder before the window is applied to it: a count of the page
		// would be the page size, which is the one number the caller already knows.
		const counted = query.clone();
		query.orderBy('level.id', 'ASC').offset(Math.max(filter.skip ?? 0, 0)).limit(take);

		const [rows, total] = await Promise.all([query.getMany(), counted.getCount()]);

		return { items: this.toAvailabilities(rows as any[]), total };
	}

	/**
	 * The level read a filter selects, before any window or order is applied to it.
	 *
	 * Both reads above start here so that the filters, the join and the tenant scope are one statement: a
	 * second builder assembled beside this one is how a paged read and a list read end up answering different
	 * sets for the same arguments.
	 *
	 * **`withDeleted` is stated on the builder rather than spread into a filter object**, which is why this
	 * read can honour it while a caller that only forwards options cannot: a query builder applies its own
	 * soft-delete condition, and `withDeleted()` is how it is lifted. The flag travels with the filters so a
	 * GraphQL field can offer the same visibility the REST route does.
	 */
	private levelReadOf(filter: { warehouseId?: ID; variantId?: ID; withDeleted?: boolean }) {
		const query = this.levelRead();

		if (filter.withDeleted) {
			query.withDeleted();
		}

		if (filter.warehouseId) {
			query.andWhere('aggregate.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
		}
		if (filter.variantId) {
			query.andWhere('level.variantId = :variantId', { variantId: filter.variantId });
		}
		this.scopeToTenant(query);

		return query;
	}

	/**
	 * The rows a level read answered, as the availability each one derives.
	 *
	 * The location comes from the aggregate the join reached, because the level table has no location column of
	 * its own.
	 */
	private toAvailabilities(rows: any[]): IStockAvailability[] {
		return rows.map((row) => this.toAvailability(row as WarehouseProductVariant, this.locationOf(row)));
	}

	/**
	 * The location of a level row that {@link levelRead} answered.
	 *
	 * TypeORM hydrates a column selected from a joined alias onto the relation the join walked, so the location
	 * is on the level's `warehouseProduct`. The two flat spellings are what the rows of a read assembled without
	 * that relation carry.
	 */
	private locationOf(row: any): ID {
		return row.warehouseProduct?.warehouseId ?? row.warehouseId ?? row.__aggregate_warehouseId;
	}

	/**
	 * Reads one level row by its id, or null when no level holds it.
	 *
	 * This is the read a resource route answers with: the level is addressed by its id there, and its
	 * location comes from the aggregate it hangs from rather than from the caller.
	 */
	public async findLevelById(id: ID): Promise<IStockAvailability | null> {
		const query = this.levelRead().where('level.id = :id', { id });
		this.scopeToTenant(query);

		const row = await query.getOne();
		if (!row) {
			return null;
		}
		return this.toAvailability(row, this.locationOf(row));
	}

	/** Reads one level row, or null when the variant is not stocked at that location. */
	public async findLevel(warehouseId: ID, variantId: ID): Promise<IStockAvailability | null> {
		const query = this.levelRead()
			.where('aggregate.warehouseId = :warehouseId', { warehouseId })
			.andWhere('level.variantId = :variantId', { variantId });
		this.scopeToTenant(query);

		const level = await query.getOne();
		return level ? this.toAvailability(level, warehouseId) : null;
	}

	/**
	 * Availability of a variant at a location. A variant that is not stocked there has none, which is
	 * a different answer from zero on hand.
	 */
	public async availableQuantity(warehouseId: ID, variantId: ID): Promise<number> {
		const level = await this.findLevel(warehouseId, variantId);
		return level ? level.availableQuantity : 0;
	}

	/**
	 * Names the bin a variant is kept in at a location.
	 *
	 * The home bin is the level row's own `binId` — the record of the operator's decision about where the
	 * stock lives, which a pick reads to know where to send the picker — and this is its only writer. It is
	 * a method of this service rather than of the caller because the level table is this service's own, and
	 * because the write has to join the caller's transaction: a put-away that named a bin while its
	 * movement rolled back would leave a level pointing at a bin the ledger has never been told about.
	 *
	 * A location that does not stock the variant has no level row to name a bin on, and the write answers
	 * `false` rather than creating one: a level row exists because stock exists, and a put-away that runs
	 * before the receipt is a caller mistake its caller is better placed to report.
	 *
	 * @param input The location, the variant and the bin.
	 * @param manager The transaction to write inside, when the caller is already in one.
	 * @param expectation The version the request accepted, when it accepted one.
	 * @returns Whether a level row was found and named.
	 */
	public async setHomeBin(
		input: { warehouseId: ID; variantId: ID; binId: ID },
		manager?: EntityManager,
		expectation: TVersionExpectation | undefined = acceptedVersionExpectation()
	): Promise<boolean> {
		const run = async (transactional: EntityManager): Promise<boolean> => {
			const level = await this.findLevelRow(transactional, input.warehouseId, input.variantId);

			// A level of another tenant is answered as one that is not there, like any other write of this
			// engine for a request (review R2-01).
			if (!level || !(await this.isLevelInScope(transactional, level, requestTenantScope()))) {
				return false;
			}

			// Naming a home bin is a write on the level row like any other, so it goes through the same
			// conditional write: the address is part of the state a caller reads, and a declaration that
			// overwrote a concurrent one would be the same lost update as a quantity.
			await this.commitLevelUpdate(transactional, {
				levelId: level.id,
				version: this.readVersion(level),
				patch: { binId: input.binId },
				expectation
			});

			return true;
		};

		return manager ? run(manager) : this.dataSource.transaction(run);
	}

	/**
	 * Puts the level rows back in agreement with the movement ledger.
	 *
	 * The ledger is the truth and the level tables are its cache, so a level whose `quantity` is not
	 * the sum of its own movements is corrected to that sum. The correction is written to the level row
	 * under a compare-and-set on the version it read, and the report names every level it moved
	 * together with the numbers that decided it.
	 *
	 * Why the correction is not written as a movement: a movement is applied to *both* sides of the
	 * invariant — it moves the level row and it adds its own quantity to the sum it is compared
	 * against — so `level − ledger` is unchanged by any movement, and a level the ledger disagrees with
	 * cannot be brought back into agreement by one. Writing a correcting movement would therefore leave
	 * exactly as much drift as it found and would walk the level further away on every run. The one
	 * input that can close the gap is the ledger itself, so that is what the level row is set from.
	 *
	 * The lock and the compare-and-set are what keep a concurrent movement from being overwritten: the
	 * row lock is taken *before* the level is read, so the value being replaced is one no other writer
	 * can move while this correction is computed, and the write is still predicated on the version it
	 * read. A level that already agrees with its ledger is not written at all — the report says so by
	 * leaving it out, which is what makes a second run report nothing.
	 *
	 * The whole run is one transaction, so a failure partway through leaves the levels as they were
	 * rather than a half-corrected set, and every correction moves the aggregate its level hangs from by
	 * the same delta, so a product-level row stays the sum of its variant rows.
	 *
	 * **A level with no ledger at all is adopted, not zeroed.** The ledger is the truth only for what it
	 * has recorded. A level that holds stock while not one movement names it predates the ledger — the
	 * platform's warehouse quantities were written long before this package existed, and its own quantity
	 * route still writes them without a movement — so "the sum of its movements" is not a fact about that
	 * stock, it is the absence of one. Correcting such a level to that empty sum would destroy real stock
	 * on the first run. Its quantity is instead recorded as the level's **opening balance**: one movement,
	 * `quantityBefore = 0` and `quantityAfter =` the level's quantity, of the shape doc 09 §4.3 states for
	 * "an opening balance is recorded for a level with no history" (`RECEIPT` against `MIGRATION`, reason
	 * `OPENING_BALANCE`; a negative pre-ledger level is an `ADJUSTMENT`). The level row is not written, so
	 * its version does not move, and the report lists it with `quantityAfter` equal to `quantityBefore`
	 * while `ledgerQuantity` says the ledger held nothing — which is how a reader tells an adoption from a
	 * correction. The ledger and the level then agree, so a second run reports nothing. The count is read
	 * under the level's row lock, so two runs cannot both adopt the same level.
	 *
	 * @param filter which level rows the run walks, and how many.
	 * @param expectation the version the request accepted, when it accepted one. A run that corrects one
	 * level honours it; a run that walks many states why it cannot, and the per-row compare-and-set
	 * remains the guarantee for the rows it does correct.
	 * @returns what the run scanned and what it corrected, with the numbers that decided each one.
	 */
	public async reconcile(
		filter: IStockReconciliationFilter = {},
		expectation: TVersionExpectation | undefined = acceptedVersionExpectation()
	): Promise<IStockReconciliation> {
		const take = Number.isFinite(filter.take) ? Number(filter.take) : 200;

		return await this.dataSource.transaction(async (manager: EntityManager) => {
			const levels = await this.levelsToReconcile(manager, filter, take);
			const corrections: IStockLevelCorrection[] = [];

			for (const level of levels) {
				const warehouseId = level.warehouseId ?? level.__aggregate_warehouseId;
				if (!warehouseId) {
					continue;
				}

				// The row lock is taken before the level is read, so the quantity being replaced is one
				// no concurrent movement can move while this correction is computed.
				await this.lockLevelRow(manager, level.id, filter.lockTimeoutMs);
				const locked = await manager.findOne(WarehouseProductVariant, { where: { id: level.id } });
				const quantityBefore = Number(locked?.quantity ?? 0);
				const ledgerQuantity = await this.ledgerQuantityOf(manager, warehouseId, level.variantId);

				if (ledgerQuantity === quantityBefore) {
					continue;
				}

				// No movement names this level, so its quantity predates the ledger rather than disagreeing
				// with it: record that quantity as the opening balance instead of correcting it to nothing.
				if ((await this.ledgerMovementCountOf(manager, warehouseId, level.variantId)) === 0) {
					await this.adoptOpeningBalance(manager, locked ?? level, warehouseId, quantityBefore);

					corrections.push({
						levelId: level.id,
						warehouseId,
						variantId: level.variantId,
						quantityBefore,
						ledgerQuantity,
						quantityAfter: quantityBefore
					});
					continue;
				}

				await this.correctLevel(manager, locked ?? level, quantityBefore, ledgerQuantity, expectation);

				corrections.push({
					levelId: level.id,
					warehouseId,
					variantId: level.variantId,
					quantityBefore,
					ledgerQuantity,
					quantityAfter: ledgerQuantity
				});
			}

			return { scanned: levels.length, corrected: corrections.length, corrections };
		});
	}

	/*
	|--------------------------------------------------------------------------
	| Internals
	|--------------------------------------------------------------------------
	*/

	/**
	 * The joined level read every availability lookup builds.
	 *
	 * The location of a level row is a property of the product-level aggregate it belongs to, so the
	 * join is stated once here rather than repeated by each read with a chance to drift.
	 */
	private levelRead() {
		return this.dataSource.manager
			.createQueryBuilder(WarehouseProductVariant, 'level')
			.innerJoin('level.warehouseProduct', 'aggregate')
			.select(['level.id', 'level.variantId', 'level.quantity', 'level.reservedQuantity'])
			.addSelect([
				'level.safetyStock',
				'level.incomingQuantity',
				'level.isUnlimited',
				'level.allowBackorder',
				'level.backorderLimit',
				// The counter travels with the availability because a caller can only condition a write
				// on a version it has read: a level reported without one is a level no client can
				// protect.
				'level.version',
				'aggregate.warehouseId'
			]);
	}

	/**
	 * Narrows a level read to the tenant the request runs in.
	 *
	 * A caller with no tenant — a worker, a migration, a system context — is not narrowed: those reads
	 * are the platform’s own and span every tenant by design.
	 *
	 * A level with no tenant of its own is its aggregate's, exactly as the write path counts it
	 * (`scopeOfLevel`), so the reads and the writes of this engine agree about whose a level is.
	 */
	private scopeToTenant(query: any): void {
		narrowLevelReadToTenant(query, RequestContext.currentTenantId());
	}

	/**
	 * The level rows a reconciliation walks: the caller’s tenant, the requested location and variant,
	 * at most a batch of them.
	 */
	private async levelsToReconcile(
		manager: EntityManager,
		filter: IStockReconciliationFilter,
		take: number
	): Promise<TReconcilableLevel[]> {
		const query = manager
			.createQueryBuilder(WarehouseProductVariant, 'level')
			.innerJoin('level.warehouseProduct', 'aggregate')
			.select(['level.id', 'level.variantId', 'level.warehouseProductId', 'level.quantity'])
			.addSelect(['level.version', 'level.tenantId', 'aggregate.warehouseId'])
			.limit(take);

		if (filter.warehouseId) {
			query.andWhere('aggregate.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
		}
		if (filter.variantId) {
			query.andWhere('level.variantId = :variantId', { variantId: filter.variantId });
		}
		this.scopeToTenant(query);

		return (await query.getMany()) as TReconcilableLevel[];
	}

	/**
	 * Sums a level’s movement ledger.
	 *
	 * The sum is the number the level row is supposed to hold: the level tables are a cache of the
	 * ledger, and every quantity change is one row of it.
	 */
	private async ledgerQuantityOf(manager: EntityManager, warehouseId: ID, variantId: ID): Promise<number> {
		const raw = await manager
			.createQueryBuilder(StockMovement, 'movement')
			.select('COALESCE(SUM(movement.quantity), 0)', 'total')
			.where('movement.warehouseId = :warehouseId', { warehouseId })
			.andWhere('movement.variantId = :variantId', { variantId })
			.getRawOne();

		return Number(raw?.total ?? 0);
	}

	/**
	 * Counts the movements that name a level's location and variant.
	 *
	 * A sum of zero cannot tell a level whose movements cancel out from a level that has none, and the two
	 * are opposite cases for a reconciliation: the first disagrees with its ledger, the second predates it.
	 * The count is the only thing that separates them. It is read on the run's own transaction, after the
	 * level's row lock, so it cannot change underneath the decision it informs.
	 */
	private async ledgerMovementCountOf(manager: EntityManager, warehouseId: ID, variantId: ID): Promise<number> {
		return await manager.count(StockMovement, { where: { warehouseId, variantId } as any });
	}

	/**
	 * Records the quantity a level already holds as its opening balance in the ledger.
	 *
	 * The level row is left exactly as it is: the stock is real, and what was missing is the ledger row that
	 * explains it. The movement is the one doc 09 §4.3 states for "an opening balance is recorded for a level
	 * with no history", stamped with the level's own scope like every other movement this engine writes, and
	 * naming the level as its document because no other document caused it.
	 *
	 * @param manager the transaction the run holds.
	 * @param level the level row as it was read under its lock.
	 * @param warehouseId the location the level is held at.
	 * @param quantity the quantity the level holds, which becomes its opening balance.
	 */
	private async adoptOpeningBalance(
		manager: EntityManager,
		level: WarehouseProductVariant,
		warehouseId: ID,
		quantity: number
	): Promise<void> {
		const scope = await this.scopeOfLevel(manager, level);
		const reserved = Number(level.reservedQuantity ?? 0);

		const movement = manager.create(StockMovement, {
			tenantId: scope.tenantId,
			organizationId: scope.organizationId,
			warehouseId,
			warehouseProductVariantId: level.id,
			warehouseProductId: level.warehouseProductId,
			variantId: level.variantId,
			// A receipt brings stock in; a level that was already below zero before the ledger existed (an
			// unlimited or backordered one) is a correction rather than an arrival.
			type: quantity >= 0 ? StockMovementType.RECEIPT : StockMovementType.ADJUSTMENT,
			quantity,
			quantityBefore: 0,
			quantityAfter: quantity,
			reservedBefore: reserved,
			reservedAfter: reserved,
			referenceType: StockMovementReferenceType.MIGRATION,
			referenceId: level.id,
			reason: StockReasonCode.OPENING_BALANCE,
			note: 'Opening balance adopted by a reconciliation: the level held stock that no movement recorded.',
			occurredAt: new Date()
		} as any);

		await manager.save(StockMovement, movement);
	}

	/**
	 * Writes one level row to the quantity its ledger sums to, under the version it was read at.
	 *
	 * The write is a compare-and-set — `UPDATE … SET quantity = ?, version = version + 1 WHERE id = ?
	 * AND version = ?` — so a level another writer moved between the read and this statement is refused
	 * rather than overwritten, exactly like every other write to a level row. The aggregate the level
	 * hangs from takes the same delta, so a product-level row stays the sum of its variant rows.
	 *
	 * Nothing is written to the movement ledger here. The ledger is the input of this correction, not
	 * its output: a movement moves the level and the sum it is compared against by the same quantity,
	 * so a correcting movement would leave the drift it was meant to close exactly where it was.
	 *
	 * @param manager the transaction the run holds.
	 * @param level the level row as it was read under its lock.
	 * @param quantityBefore the quantity the level held when the correction was computed.
	 * @param ledgerQuantity the sum of the level’s movements, which is what it is corrected to.
	 * @param expectation the version the request accepted, when it accepted one.
	 * @throws ApiException with `ENTITY_VERSION_CONFLICT` when the row moved past the version this
	 * correction was computed from.
	 */
	private async correctLevel(
		manager: EntityManager,
		level: WarehouseProductVariant,
		quantityBefore: number,
		ledgerQuantity: number,
		expectation?: TVersionExpectation
	): Promise<void> {
		// The correction is the kernel's conditional write, run on this run's transaction: the version
		// the statement checks is the version it increments, so a row another writer moved between the
		// read and this statement is refused rather than overwritten.
		await this.commitLevelUpdate(manager, {
			levelId: level.id,
			version: this.readVersion(level),
			patch: { quantity: ledgerQuantity },
			expectation
		});

		// The delta is taken from the quantity the correction was computed against rather than from the
		// row the write just produced, so the aggregate moves by exactly what the level moved by.
		await this.applyAggregateDelta(manager, level, ledgerQuantity - quantityBefore, 0);
	}

	/**
	 * Resolves the level row of a `(location, variant)` pair, creating it with the documented defaults
	 * when the variant has never been stocked at that location.
	 *
	 * A level row is addressed by `(location, variant)` — the pair the movement always carries — and
	 * that pair is resolved first. The row standing there is the ordinary case, and it is the level's
	 * own product that the movement is recorded against, so a caller that cares only about the variant
	 * does not have to state a product at all. A product the caller *does* state is a claim about which
	 * product's level the movement belongs to; a claim the level contradicts is a real conflict and is
	 * refused rather than written against a row of another product.
	 *
	 * A product is genuinely required for the one case that has nothing to take it from: a level that
	 * does not exist yet has to be created, and the product-level aggregate row it hangs from is what
	 * names it. That product is not unknowable, though — a variant belongs to exactly one product, and
	 * the variant table states which — so a movement that stocks a variant at a location for the first
	 * time is answered with the variant’s own product. A caller that states a product has answered it
	 * already, and a statement the variant contradicts is refused rather than written against either
	 * reading: the two name two different stock items.
	 */
	private async resolveLevel(
		manager: EntityManager,
		input: TStockMovementInput
	): Promise<WarehouseProductVariant> {
		// 🛑 **Whose stock this is, before anything else is read.** A movement written for a request moves
		// the request's tenant's stock and nobody else's (review R2-01): every document of this package
		// names a location, a variant and often a level by identifier, and an identifier is not an
		// authorisation. The location is checked first because it is stamped on the ledger row whatever
		// level the movement resolves; the level, the aggregate and the product are checked where each is
		// resolved below. A caller with no request — the expiry sweep, a migration — has no tenant and
		// spans every tenant, as the engine's scoped reads already treat it.
		const scope = requestTenantScope();
		await assertLocationInScope(manager, input.warehouseId, scope);

		if (input.levelId) {
			const byId = await manager.findOne(WarehouseProductVariant, { where: { id: input.levelId } });
			if (!byId || !(await this.isLevelInScope(manager, byId, scope))) {
				throw inventoryError(
					InventoryErrorCode.LEVEL_NOT_FOUND,
					'The stock level named by the movement does not exist.',
					{ notFound: true, details: { levelId: input.levelId } }
				);
			}
			await this.assertLevelHoldsProduct(manager, byId, input.productId);
			return byId;
		}

		const existing = await this.findLevelRow(manager, input.warehouseId, input.variantId);
		if (existing) {
			if (!(await this.isLevelInScope(manager, existing, scope))) {
				// The pair is answered as a level that does not exist, and the refusal states only what the
				// caller stated: the identifier of another tenant's level is not something to hand back.
				throw inventoryError(
					InventoryErrorCode.LEVEL_NOT_FOUND,
					'The stock level named by the movement does not exist.',
					{ notFound: true, details: { warehouseId: input.warehouseId, variantId: input.variantId } }
				);
			}
			await this.assertLevelHoldsProduct(manager, existing, input.productId);
			return existing;
		}

		const aggregate = await this.resolveAggregate(
			manager,
			input.warehouseId,
			input.productId,
			input.variantId,
			scope
		);

		// A level row is created with the documented defaults, never with a caller-supplied quantity:
		// the opening quantity arrives as the movement that is being applied right now.
		//
		// The tenant and the organization come from the aggregate, which carries them because the product
		// the aggregate belongs to does. They are stamped here rather than left to a subscriber because a
		// row this package writes and this package reads has to be visible to its own scoped reads: the
		// availability lookups filter on the tenant, so an unstamped level is a level nothing can find.
		const created = manager.create(WarehouseProductVariant, {
			tenantId: aggregate.tenantId,
			organizationId: aggregate.organizationId,
			warehouseProductId: aggregate.id,
			variantId: input.variantId,
			quantity: 0,
			reservedQuantity: 0,
			incomingQuantity: 0,
			safetyStock: 0,
			allowBackorder: false,
			trackInventory: true,
			isUnlimited: false,
			version: 1
		} as any);
		return await manager.save(WarehouseProductVariant, created);
	}

	/**
	 * The tenant and organization a level row's own rows belong to.
	 *
	 * A level written before this package stamped its rows has neither, and a movement written for it has
	 * to carry the scope anyway: the ledger is read through tenant-scoped queries, so an unstamped
	 * movement is a movement the ledger cannot report and a reconciliation cannot count. The aggregate is
	 * the authority — it is stamped from the product — so the level's own values are used when they are
	 * there and the aggregate answers for the rows that predate the stamping.
	 *
	 * @param manager The transaction the write is running in.
	 * @param level The level row the movement is being written for.
	 * @returns The scope, either member of which may be absent when neither row carries one.
	 */
	private async scopeOfLevel(
		manager: EntityManager,
		level: WarehouseProductVariant
	): Promise<{ tenantId?: ID; organizationId?: ID }> {
		if (level.tenantId && level.organizationId) {
			return { tenantId: level.tenantId, organizationId: level.organizationId };
		}

		const aggregate = level.warehouseProductId
			? await manager.findOne(WarehouseProduct, { where: { id: level.warehouseProductId } })
			: null;

		return {
			tenantId: level.tenantId ?? aggregate?.tenantId ?? undefined,
			organizationId: level.organizationId ?? aggregate?.organizationId ?? undefined
		};
	}

	/**
	 * Whether a level row belongs to the tenant a write runs for.
	 *
	 * The level's tenant is read the way the movement is stamped — the level's own, or its aggregate's for
	 * a row that predates the stamping — so the check and the stamp can never disagree about whose stock
	 * a row is. A scope with no tenant is a system caller's, and every level is in it. A level with no
	 * tenant at all is not in a tenant's scope: fail closed, because "nobody's" is not "the caller's".
	 *
	 * @param manager The transaction the write is running in.
	 * @param level The level row the movement resolved.
	 * @param scope The tenant the write runs for.
	 * @returns True when the level is the scope's to move.
	 */
	private async isLevelInScope(
		manager: EntityManager,
		level: WarehouseProductVariant,
		scope: IInventoryScope
	): Promise<boolean> {
		if (!scope.tenantId) {
			return true;
		}

		const { tenantId } = await this.scopeOfLevel(manager, level);

		return !!tenantId && String(tenantId) === String(scope.tenantId);
	}

	/**
	 * Reads the level row standing at a location for a variant.
	 *
	 * The location is a property of the product-level aggregate the level row belongs to, so the read
	 * joins through it rather than filtering a column the level table does not have — the same read the
	 * public availability lookups use.
	 */
	private async findLevelRow(
		manager: EntityManager,
		warehouseId: ID,
		variantId: ID
	): Promise<WarehouseProductVariant | null> {
		return await manager
			.createQueryBuilder(WarehouseProductVariant, 'level')
			.innerJoin('level.warehouseProduct', 'aggregate')
			.where('aggregate.warehouseId = :warehouseId', { warehouseId })
			.andWhere('level.variantId = :variantId', { variantId })
			.getOne();
	}

	/**
	 * Refuses a movement whose stated product is not the product the level belongs to.
	 *
	 * The check is skipped when the caller stated no product, because the movement is then addressed
	 * by the level it resolved and there is nothing to disagree with. A caller that stated one is
	 * answered with the conflict rather than with a write against a row it did not mean: the two
	 * readings name two different levels, and picking one of them silently is how a quantity lands on
	 * the wrong product.
	 */
	private async assertLevelHoldsProduct(
		manager: EntityManager,
		level: WarehouseProductVariant,
		productId?: ID
	): Promise<void> {
		if (!productId || !level.warehouseProductId) {
			return;
		}

		const aggregate = await manager.findOne(WarehouseProduct, { where: { id: level.warehouseProductId } });
		if (aggregate && aggregate.productId && String(aggregate.productId) !== String(productId)) {
			throw invariantViolation(
				'INV-01',
				'The level at this location holds another product, so the movement cannot be recorded against the product it names.',
				{
					warehouseId: aggregate.warehouseId,
					level: {
						id: level.id,
						variantId: level.variantId,
						productId: aggregate.productId,
						statedProductId: productId
					}
				}
			);
		}
	}

	/**
	 * Resolves the product-level aggregate row that owns the level row of a first-time stock, creating
	 * it when the product has never been stocked at that location.
	 *
	 * This runs only for a level that does not exist yet, which is why the product has to be resolved
	 * here: the aggregate row is what gives the new level its product, and a movement that stocks a
	 * variant at a location for the first time is the one movement that cannot be addressed by the
	 * level it is about.
	 *
	 * The product a caller states is the product the movement claims to be about, and the variant’s own
	 * product is what the variant says it is. The two agreeing is the ordinary case. The caller stating
	 * nothing is answered with the variant’s product, because a variant belongs to exactly one product
	 * and a level of that variant cannot hold another — the product is therefore knowable without the
	 * caller, and demanding it would refuse a receipt into a location that has simply never stocked the
	 * variant before. The caller stating something the variant contradicts is a real conflict between
	 * two readings of the same stock item, and it is refused rather than resolved in favour of either.
	 *
	 * **Every row it resolves has to be the scope's.** The location was checked by the caller; the variant,
	 * the product and an aggregate that already stands are checked here, each answered as one that does
	 * not exist when it belongs to another tenant — a first-time receipt that named another tenant's
	 * variant or product would otherwise create a level of that tenant's stock, stamped with that
	 * tenant's scope, at a location of the caller's.
	 *
	 * @param manager The transaction the movement runs in.
	 * @param warehouseId The location of the first-time stock.
	 * @param productId The product the caller stated, when it stated one.
	 * @param variantId The variant the movement is about, which owns the product when none is stated.
	 * @param scope The tenant the write runs for; empty for a system caller.
	 */
	private async resolveAggregate(
		manager: EntityManager,
		warehouseId: ID,
		productId?: ID,
		variantId?: ID,
		scope: IInventoryScope = {}
	): Promise<WarehouseProduct> {
		const statedProductId = productId;
		const variant = variantId ? await this.variantOf(manager, variantId) : undefined;

		const variantInScope = !!variant && String(variant.tenantId ?? '') === String(scope.tenantId);
		if (variantId && scope.tenantId && !variantInScope) {
			throw inventoryError(
				InventoryErrorCode.VARIANT_NOT_FOUND,
				'The product variant named by the movement does not exist.',
				{ notFound: true, details: { variantId } }
			);
		}

		const variantProductId = variant?.productId ?? undefined;
		const resolvedProductId = statedProductId ?? variantProductId;

		if (!resolvedProductId) {
			throw invariantViolation(
				'INV-01',
				'A level row is addressed by its product, so the movement must carry the product id.',
				{ warehouseId }
			);
		}

		const existing = await manager.findOne(WarehouseProduct, {
			where: { warehouseId, productId: resolvedProductId }
		});

		// The product has to exist before anything is decided about it: a movement for a product that is
		// not there is a missing product, which is a different answer from a disagreement with the variant.
		const product = await manager.findOne(Product, { where: { id: resolvedProductId } });
		if (!product || (scope.tenantId && String(product.tenantId ?? '') !== String(scope.tenantId))) {
			throw inventoryError(InventoryErrorCode.LEVEL_NOT_FOUND, 'The product named by the movement does not exist.', {
				notFound: true,
				details: { productId: resolvedProductId }
			});
		}

		// And a stated product is checked against the variant *before* an aggregate of that product is
		// resolved: a location that already stocks the product the caller named must not take a movement
		// for a variant that belongs to another one, which is what an unresolved disagreement would do.
		if (statedProductId && variantProductId && String(statedProductId) !== String(variantProductId)) {
			throw invariantViolation(
				'INV-01',
				'The variant belongs to another product, so the movement cannot be recorded against the product it names.',
				{ warehouseId, variantId, productId: resolvedProductId, statedProductId, variantProductId }
			);
		}

		if (existing) {
			if (scope.tenantId && String(existing.tenantId ?? '') !== String(scope.tenantId)) {
				throw inventoryError(
					InventoryErrorCode.LEVEL_NOT_FOUND,
					'The stock level named by the movement does not exist.',
					{ notFound: true, details: { warehouseId, productId: resolvedProductId } }
				);
			}

			return existing;
		}

		const created = manager.create(WarehouseProduct, {
			warehouseId,
			productId: resolvedProductId,
			quantity: 0,
			reservedQuantity: 0,
			incomingQuantity: 0,
			safetyStock: 0,
			allowBackorder: false,
			trackInventory: true,
			isUnlimited: false,
			version: 1,
			tenantId: product.tenantId,
			organizationId: product.organizationId
		} as any);
		return await manager.save(WarehouseProduct, created);
	}

	/**
	 * Reads the product a variant belongs to, for a caller that has to state it.
	 *
	 * The ledger row carries the variant's product as a denormalised reference, and the variant table is
	 * where that answer lives — the manual-correction and cycle-count paths both need it before they can
	 * state a movement, which is why this is public rather than private.
	 *
	 * **It is read through the repository rather than as raw SQL, and that is not style.** Each caller used
	 * to carry its own `SELECT … WHERE "id" = $1` — a PostgreSQL placeholder on a platform that runs three
	 * dialects — so the first movement that had to *create* a level on the embedded dialect died with
	 * `RangeError: Too many parameter values were provided`, which is better-sqlite3 refusing a bound
	 * parameter its statement has no placeholder for. A repository read has no placeholders to get wrong,
	 * so the dialect cannot disagree with the caller.
	 *
	 * @param manager The transaction the read runs in.
	 * @param variantId The variant to read.
	 * @returns The product of the variant, or undefined when the variant names none.
	 */
	public async productOfVariant(manager: EntityManager, variantId: ID): Promise<ID | undefined> {
		return (await this.variantOf(manager, variantId))?.productId ?? undefined;
	}

	/**
	 * Reads the members of a variant a movement is decided by: its product, and the tenant it belongs to.
	 *
	 * @param manager The transaction the read runs in.
	 * @param variantId The variant to read.
	 * @returns The variant's product and tenant, or null when no variant holds the id.
	 */
	private async variantOf(
		manager: EntityManager,
		variantId: ID
	): Promise<{ productId?: ID; tenantId?: ID } | null> {
		return (await manager.findOne(ProductVariant, {
			where: { id: variantId },
			select: { id: true, productId: true, tenantId: true }
		} as never)) as { productId?: ID; tenantId?: ID } | null;
	}

	/**
	 * The placeholder a bound parameter is written as on this connection.
	 *
	 * One read in this service cannot go through a repository — `warehouse_bin` belongs to the warehouse
	 * package, which this one does not depend on — so it is raw SQL, and raw SQL has to say `$1` on
	 * PostgreSQL and `?` everywhere else. That difference is what the class's other raw reads got wrong,
	 * and the reason this is a method rather than three string literals.
	 *
	 * @param manager The manager whose connection decides the form.
	 * @param position The parameter's position, counted from one.
	 * @returns The placeholder text.
	 */
	private placeholder(manager: EntityManager, position = 1): string {
		return (manager.connection.options.type as DatabaseTypeEnum) === DatabaseTypeEnum.postgres
			? `$${position}`
			: '?';
	}

	/**
	 * Locks the level row for the duration of the transaction.
	 *
	 * SQLite has a single writer, so the transaction itself is the lock and there is nothing to take.
	 */
	private async lockLevelRow(manager: EntityManager, levelId: ID, timeoutMs?: number): Promise<void> {
		const dialect = manager.connection.options.type as DatabaseTypeEnum;
		const timeout = Number.isFinite(timeoutMs) ? Number(timeoutMs) : DEFAULT_LOCK_TIMEOUT_MS;

		if (dialect === DatabaseTypeEnum.postgres) {
			// `set_config(…, true)` is SET LOCAL in a form that takes a parameter: PostgreSQL's SET takes none, and
			// `SET LOCAL lock_timeout = $1` was answered `syntax error at or near "$1"` on every movement.
			await manager.query(`SELECT set_config('lock_timeout', $1, true)`, [`${timeout}ms`]);
			await manager.query('SELECT "id" FROM "warehouse_product_variant" WHERE "id" = $1 FOR UPDATE', [levelId]);
			return;
		}
		if (dialect === DatabaseTypeEnum.mysql) {
			await manager.query('SET SESSION innodb_lock_wait_timeout = ?', [Math.ceil(timeout / 1000)]);
			await manager.query('SELECT `id` FROM `warehouse_product_variant` WHERE `id` = ? FOR UPDATE', [levelId]);
			return;
		}
		// SQLite (and better-sqlite3) serialise writers at the database level.
	}

	/**
	 * Applies one movement against an already-locked level row, retrying the compare-and-set when a
	 * competing writer won the row between the read and the update.
	 *
	 * The order inside one attempt is the property the ledger rests on: the level is read, the state it
	 * would reach is computed and validated, the level is written **under a compare-and-set**, and the
	 * ledger row that records the change is written only once that write is known to have won. An
	 * attempt that loses the row therefore leaves nothing behind at all — the movement it computed is
	 * discarded with the attempt — so however many retries a contended write takes, the ledger holds
	 * exactly one row per logical movement and the level stays the sum of its movements.
	 *
	 * The compare-and-set itself is the kernel's conditional write, run on this transaction. A caller
	 * that stated the version it read is refused with `ENTITY_VERSION_CONFLICT` the moment the row has
	 * moved past it, because the value it reasoned about no longer exists and re-running the attempt
	 * would write the decision it made about that value. A caller that stated none is measured against
	 * the version read under the row lock, and contention there is retried rather than reported: that
	 * reader had no decision to invalidate, so waiting for the row is the right answer and the three
	 * attempts with increasing backoff are what a busy pick face looks like from the inside.
	 */
	private async applyWithRetry(
		manager: EntityManager,
		levelId: ID,
		input: TStockMovementInput,
		quantityDelta: number,
		reservedDelta: number,
		expectation?: TVersionExpectation,
		attempt = 0
	): Promise<IAppliedMovement> {
		const level = await manager.findOne(WarehouseProductVariant, { where: { id: levelId } });
		if (!level) {
			throw inventoryError(InventoryErrorCode.LEVEL_NOT_FOUND, 'The stock level disappeared during the write.', {
				notFound: true,
				details: { levelId }
			});
		}

		const quantityBefore = Number(level.quantity ?? 0);
		const reservedBefore = Number(level.reservedQuantity ?? 0);
		const quantityAfter = quantityBefore + quantityDelta;
		const reservedAfter = reservedBefore + reservedDelta;

		const context = await this.portContextOf(manager, level, input, {
			quantityBefore,
			quantityAfter,
			reservedBefore,
			reservedAfter
		});

		await this.assertPeriodOpen(manager, context);

		this.assertInvariants(
			input.type,
			level,
			quantityAfter,
			reservedAfter,
			input.allowBackorder,
			input.respectSafetyStock,
			await this.mayGoNegative(manager, context)
		);

		const binId = await this.resolveBin(manager, input);

		await this.runBeforeHooks(manager, context);

		let version: number;

		try {
			version = await this.commitLevelUpdate(manager, {
				levelId: level.id,
				version: this.readVersion(level),
				patch: { quantity: quantityAfter, reservedQuantity: reservedAfter },
				expectation
			});
		} catch (error) {
			if (expectation || !this.isVersionConflict(error)) {
				throw error;
			}

			const backoff = RETRY_BACKOFF_MS[attempt];
			if (backoff === undefined) {
				throw inventoryError(
					InventoryErrorCode.CONFLICT,
					'The stock level is contended: three attempts to write it were overtaken by another writer.',
					{ details: { levelId: level.id, attempts: RETRY_BACKOFF_MS.length } }
				);
			}
			this.logger.warn(`Retrying a contended level write on ${level.id} after ${backoff}ms.`);
			await this.sleep(backoff + Math.floor(Math.random() * backoff));
			return await this.applyWithRetry(
				manager,
				levelId,
				input,
				quantityDelta,
				reservedDelta,
				expectation,
				attempt + 1
			);
		}

		// The level is this writer's. Only now is the ledger row that explains it written, inside the
		// same transaction, so the two are never apart: an attempt that lost the compare-and-set never
		// reaches this line, and an attempt that won it always records its movement exactly once.
		//
		// The movement is stamped with the scope of the level it moves, for the same reason the level is
		// stamped when it is created: every read of the ledger is tenant-scoped, so a movement without a
		// tenant is a movement the ledger cannot report.
		const scope = context ?? (await this.scopeOfLevel(manager, level));

		const movement = manager.create(StockMovement, {
			tenantId: scope.tenantId,
			organizationId: scope.organizationId,
			warehouseId: input.warehouseId,
			warehouseProductVariantId: level.id,
			warehouseProductId: level.warehouseProductId,
			variantId: input.variantId,
			binId,
			type: input.type,
			quantity: quantityDelta,
			quantityBefore,
			quantityAfter,
			reservedBefore,
			reservedAfter,
			referenceType: input.referenceType,
			referenceId: input.referenceId,
			referenceLineId: input.referenceLineId,
			reason: input.reason,
			note: input.note,
			occurredAt: context?.occurredAt ?? input.occurredAt ?? new Date(),
			createdByUserId: input['createdByUserId']
		} as any);
		const persisted = await manager.save(StockMovement, movement);

		await this.applyAggregateDelta(manager, level, quantityDelta, reservedDelta);

		await this.runAfterHooks(manager, context, persisted.id, version);

		return {
			movementId: persisted.id,
			levelId: level.id,
			version,
			quantityBefore,
			quantityAfter,
			reservedBefore,
			reservedAfter,
			binId
		};
	}

	/**
	 * The movement as the bound ports see it, or undefined when no port of the write path is bound.
	 *
	 * Built per attempt, from the level that attempt read, so a retried write is decided on fresh numbers.
	 *
	 * @param manager The open transaction.
	 * @param level The level row as this attempt read it.
	 * @param input The movement.
	 * @param change What the movement makes of the level.
	 */
	private async portContextOf(
		manager: EntityManager,
		level: WarehouseProductVariant,
		input: TStockMovementInput,
		change: TLevelChange
	): Promise<IStockMovementContext | undefined> {
		if (!this.movementHooks?.length && !this.negativePolicy && !this.periodGuard) {
			return undefined;
		}

		return {
			input,
			...(await this.scopeOfLevel(manager, level)),
			levelId: level.id,
			occurredAt: input.occurredAt ?? new Date(),
			...change,
			isUnlimited: !!level.isUnlimited,
			allowBackorder: input.allowBackorder ?? !!level.allowBackorder,
			lots: []
		};
	}

	/**
	 * Asks the period guard, when one is bound, whether the business time still accepts the movement.
	 *
	 * A movement that leaves the on-hand quantity alone changes no figure of a period, so a hold can always
	 * be placed and released.
	 */
	private async assertPeriodOpen(manager: EntityManager, context?: IStockMovementContext): Promise<void> {
		if (context && context.quantityAfter !== context.quantityBefore) {
			await this.periodGuard?.assertOpen(context, manager);
		}
	}

	/**
	 * Whether the bound negative stock policy lets the movement take the level below zero, or leave it there.
	 *
	 * The policy is asked about every movement that takes units off, not only one that ends below zero: a
	 * backdated one can leave today's level covered and still make a later balance negative.
	 */
	private async mayGoNegative(manager: EntityManager, context?: IStockMovementContext): Promise<boolean> {
		if (!context || !this.negativePolicy) {
			return false;
		}

		const takesUnits = context.quantityAfter < context.quantityBefore;
		if (!takesUnits && context.quantityAfter >= 0) {
			return false;
		}

		return (await this.negativePolicy.decide(context, manager)) === 'ALLOW';
	}

	/** Runs the `before` hooks in their order; the first refusal ends the movement with nothing written. */
	private async runBeforeHooks(manager: EntityManager, context?: IStockMovementContext): Promise<void> {
		if (!context) {
			return;
		}

		for (const hook of this.movementHooks ?? []) {
			await hook.before?.(context, manager);
		}
	}

	/** Runs the `after` hooks in their order; a refusal rolls the written movement back. */
	private async runAfterHooks(
		manager: EntityManager,
		context: IStockMovementContext | undefined,
		movementId: ID,
		levelVersion: number
	): Promise<void> {
		if (!context) {
			return;
		}

		const recorded = { ...context, movementId, levelVersion };
		for (const hook of this.movementHooks ?? []) {
			await hook.after?.(recorded, manager);
		}
	}

	/**
	 * The version-predicated level write, run on the transaction the caller already holds.
	 *
	 * `commitVersionedUpdate` is the platform's conditional write: it resolves the version the caller
	 * accepted, predicates the `UPDATE` on it and increments it in the same statement, so the affected
	 * row count is the whole answer and there is no window between deciding and acting. It reaches
	 * storage through the service it is handed, and the service this engine would hand it writes on its
	 * own connection — a second transaction, which would commit a level apart from the ledger row that
	 * explains it. The adapter below is that same helper's storage surface bound to the caller's
	 * transaction, so the statement, the conflict and the increment stay the kernel's while the
	 * transaction stays the caller's, and no level is ever written by two statements.
	 *
	 * @param manager The open transaction.
	 * @param options The level, the version its invariants were measured against, the columns to write,
	 * and the version the request accepted when it accepted one.
	 * @returns The version the level now holds.
	 * @throws ApiException with `ENTITY_VERSION_CONFLICT` when the level moved past the accepted
	 * version, or with `RESOURCE_NOT_FOUND` when it is gone.
	 */
	private async commitLevelUpdate(
		manager: EntityManager,
		options: {
			levelId: ID;
			version: number;
			patch: Record<string, unknown>;
			expectation?: TVersionExpectation;
		}
	): Promise<number> {
		const writer = {
			// The same `UPDATE … WHERE id = … AND version = …` the helper would issue through a
			// repository, said to this transaction instead: the criteria the kernel passes are the id and
			// the version, and every one of them becomes a predicate of the one statement.
			update: (criteria: Record<string, unknown>, patch: Record<string, unknown>) => {
				const builder = manager.createQueryBuilder().update(WarehouseProductVariant).set(patch);
				let scoped = builder;

				for (const [column, value] of Object.entries(criteria)) {
					scoped = scoped.andWhere(`${column} = :${column}`, { [column]: value });
				}

				return scoped.execute();
			},
			findOneByIdString: (id: ID) => manager.findOne(WarehouseProductVariant, { where: { id } as never })
		};

		const committed = await commitVersionedUpdate(
			writer as unknown as Parameters<typeof commitVersionedUpdate>[0],
			{
				id: options.levelId,
				// A caller that stated the version it read is measured against exactly that version. A
				// caller that stated none — a worker, a document deriving its own delta — is measured
				// against the version this transaction read under the row lock, which is the value its
				// invariants were just checked against; the wildcard is how that version reaches the
				// statement without a second read.
				expectation: options.expectation ?? { wildcard: true, versions: [] },
				patch: options.patch,
				readVersion: async () => options.version
			}
		);

		return committed.version;
	}

	/**
	 * Whether a failed level write failed because the row moved on.
	 *
	 * The kernel answers a conditional write that matched no row with `409`, having already told a row
	 * that moved apart from one that is gone. Only that answer is worth another attempt: every other
	 * failure would fail again, and retrying it would turn a real error into a slower one.
	 *
	 * @param error Whatever the write threw.
	 * @returns True when the row was overtaken.
	 */
	private isVersionConflict(error: unknown): boolean {
		return error instanceof HttpException && error.getStatus() === HttpStatus.CONFLICT;
	}

	/**
	 * The counter a level row holds.
	 *
	 * A row written before the column existed, or one whose value is unusable, is treated as being at
	 * one — the value the column's own default gives it — so the comparison has a number to work with
	 * rather than a gap.
	 *
	 * @param level The level row.
	 * @returns The version.
	 */
	private readVersion(level: WarehouseProductVariant): number {
		const version = Number((level as { version?: unknown })?.version ?? 1);

		return Number.isSafeInteger(version) && version > 0 ? version : 1;
	}

	/**
	 * Validates the domain invariants of a movement against the locked level state.
	 *
	 * Two rules, and both are evaluated for every movement rather than for a subset of types. A
	 * reservation-only movement leaves the on-hand quantity where it was, so the quantity rule is
	 * satisfied by construction; but the hold rule is exactly the one a pure reservation can break,
	 * and skipping it there would be skipping it where it matters most. The engine exists to make
	 * overselling impossible, so the check is unconditional and reads the values it took under the
	 * row lock.
	 *
	 * The backorder policy is the level’s own unless the caller stated one for this call, in which case
	 * that is what the hold is measured against — the override exists so a caller that has decided a
	 * demand may be backordered is not refused by the column it is overriding. The limit the policy
	 * states still comes from the level, because a per-call override loosens the policy, it does not
	 * grant a policy the level never configured.
	 *
	 * **The third rule is the safety floor, and it runs only for a movement that states it is a new
	 * demand on availability.** The two rules above say nothing about the buffer: `reservedAfter <=
	 * quantityAfter` is satisfied by a hold that has eaten the whole floor. A hold was therefore only
	 * ever measured against the floor *before* the row lock was taken, by the reservation service's own
	 * pre-flight read, and two callers competing for the last sellable unit both passed that read and
	 * both committed — the buffer that exists to protect a physical count was sold through, silently,
	 * and only on a level that actually configured one, which is why single-writer testing never met it.
	 * A caller that states `respectSafetyStock` has the floor evaluated here, against the locked values,
	 * beside every other invariant.
	 *
	 * It is refused with the availability code rather than with an invariant violation on purpose: it is
	 * the same rule the pre-flight read applies, on fresher values, so the caller that loses the race is
	 * answered with the code it already handles for "not enough of this is sellable" rather than with a
	 * second vocabulary for one condition. A level that permits a backorder — by its own column or by
	 * the caller's override — is exempt, because a backorder is by definition a demand past what is
	 * sellable, and an uncounted level has no floor to speak of.
	 *
	 * **A bound negative stock policy lifts the quantity rule for the movement it allows, and no other.** The
	 * hold rule then reads a level below zero as having nothing on hand: a level without a hold passes it, and
	 * units on hold are still not taken where the level allows no backorder.
	 */
	private assertInvariants(
		type: StockMovementType,
		level: WarehouseProductVariant,
		quantityAfter: number,
		reservedAfter: number,
		allowBackorderOverride?: boolean,
		respectSafetyStock?: boolean,
		allowNegative = false
	): void {
		const allowBackorder = allowBackorderOverride ?? !!level.allowBackorder;
		const isUnlimited = !!level.isUnlimited;
		const levelDetail = { id: level.id, type, quantityAfter, reservedAfter };

		if (respectSafetyStock && !allowBackorder && !isUnlimited) {
			const safetyStock = Number(level.safetyStock ?? 0);
			const sellableAfter = quantityAfter - safetyStock;

			if (reservedAfter > sellableAfter) {
				throw inventoryError(
					InventoryErrorCode.INSUFFICIENT_AVAILABLE,
					'Availability at this location does not cover the requested hold: the unsellable buffer is a floor a new hold may not consume.',
					{
						details: {
							...levelDetail,
							safetyStock,
							requested: reservedAfter - Number(level.reservedQuantity ?? 0),
							available: sellableAfter - Number(level.reservedQuantity ?? 0)
						}
					}
				);
			}
		}

		if (reservedAfter < 0) {
			throw invariantViolation('INV-07', 'Reserved quantity must never become negative.', {
				level: levelDetail
			});
		}

		if (quantityAfter < 0 && !isUnlimited && !allowNegative) {
			throw invariantViolation('INV-05', 'On-hand quantity must never become negative on a tracked level.', {
				level: levelDetail
			});
		}

		const onHandAfter = allowNegative ? Math.max(quantityAfter, 0) : quantityAfter;

		if (reservedAfter > onHandAfter && !isUnlimited) {
			if (!allowBackorder) {
				throw invariantViolation(
					'INV-07',
					'A hold may not exceed the on-hand quantity on a level that does not allow backorder.',
					{ level: levelDetail }
				);
			}
			const limit =
				level.backorderLimit === null || level.backorderLimit === undefined
					? undefined
					: Number(level.backorderLimit);
			if (limit !== undefined && reservedAfter - onHandAfter > limit) {
				throw invariantViolation('INV-07', 'The hold would exceed the level’s backorder limit.', {
					level: { ...levelDetail, backorderLimit: limit }
				});
			}
		}
	}

	/**
	 * Resolves the physical address of the movement.
	 *
	 * A bin-addressed movement on a location that is not binned is refused rather than silently
	 * ignored, because the caller asked for an address the location cannot honour.
	 */
	private async resolveBin(manager: EntityManager, input: IStockMovementInput): Promise<ID | undefined> {
		if (!input.binId) {
			return undefined;
		}
		// `prepareSQLQuery` rewrites the identifiers for MySQL, which reads a double quote as the start
		// of a string literal rather than of a column name; the placeholder was already chosen per
		// dialect, and the two halves have to agree.
		const rows: Array<{ warehouseId: string }> = await manager.query(
			prepareSQLQuery(`SELECT "warehouseId" FROM "warehouse_bin" WHERE "id" = ${this.placeholder(manager)}`),
			[input.binId]
		);
		const bin = rows && rows[0];
		if (!bin) {
			throw inventoryError(InventoryErrorCode.BIN_LOCATION_MISMATCH, 'The bin named by the movement does not exist.', {
				details: { binId: input.binId }
			});
		}
		if (bin.warehouseId !== input.warehouseId) {
			throw inventoryError(
				InventoryErrorCode.BIN_LOCATION_MISMATCH,
				'The bin named by the movement belongs to another location.',
				{ details: { binId: input.binId, warehouseId: input.warehouseId } }
			);
		}
		return input.binId;
	}

	/**
	 * Applies the same deltas to the product-level aggregate row, by delta and never by re-reading.
	 *
	 * A re-read and re-sum would be a second source of truth for the same number and would race with
	 * every concurrent writer on the location; the delta is applied inside the same transaction, so the
	 * aggregate is always the running sum of its variant rows.
	 *
	 * The aggregate's own counter moves with it. It is written as a delta and not as a
	 * read-modify-write, so there is no decision of a caller's for a version to protect and nothing to
	 * predicate the statement on; what the counter owes is the truth, and a counter that never moved
	 * while the row did would be a version a reader could not rely on.
	 */
	private async applyAggregateDelta(
		manager: EntityManager,
		level: WarehouseProductVariant,
		quantityDelta: number,
		reservedDelta: number
	): Promise<void> {
		if (!level.warehouseProductId) {
			return;
		}
		// **The identifiers are quoted for the configured dialect, and the deltas are bound.** Written
		// as `"quantity" + 5`, MySQL reads `"quantity"` as the *string* `quantity`, which it coerces to
		// `0` in an arithmetic context — so the statement assigned the delta over the aggregate instead
		// of adding it to it, reported one row changed, and reset the version counter to 1 on the way
		// past. The aggregate was destroyed silently, and the counter that would have let a reader
		// notice was destroyed with it.
		//
		// A `set()` callback's return value is raw SQL that nothing downstream rewrites, so the quoting
		// is decided here; the two deltas stop being interpolated at the same time, because a number
		// pasted into a statement is a number the driver never checks.
		const quantity = quoteIdentifier('quantity');
		const reservedQuantity = quoteIdentifier('reservedQuantity');
		const version = quoteIdentifier('version');

		await manager
			.createQueryBuilder()
			.update(WarehouseProduct)
			.set({
				quantity: () => `${quantity} + :quantityDelta`,
				reservedQuantity: () => `${reservedQuantity} + :reservedDelta`,
				version: () => `${version} + 1`
			})
			.where('id = :id', { id: level.warehouseProductId })
			.setParameters({ quantityDelta, reservedDelta })
			.execute();
	}

	/** Waits, without blocking the event loop. */
	private async sleep(ms: number): Promise<void> {
		await new Promise((resolve) => setTimeout(resolve, ms));
	}
}
