import { BadRequestException, HttpStatus, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { DeepPartial, In, IsNull, LessThanOrEqual, MoreThan } from 'typeorm';
import {
	AddressType,
	ID,
	IPagination,
	OrderChangeActionType,
	OrderChangeStatus,
	OrderChangeType,
	OrderStatus,
	OrderTransactionType
} from '@gauzy/contracts';
import {
	ApiErrorCode,
	ApiException,
	MultiORMEnum,
	RequestContext,
	addDecimalStrings,
	assertPlainReferencesNotForeign,
	compareDecimalStrings,
	getORMType,
	matchesExpectation,
	parseEntityVersion,
	subtractDecimalStrings
} from '@gauzy/core';
import { OrderChange } from './order-change.entity';
import { TypeOrmOrderChangeRepository } from './repository/type-orm-order-change.repository';
import { MikroOrmOrderChangeRepository } from './repository/mikro-orm-order-change.repository';
import {
	ANY_ORDER_VERSION,
	IOrderLineReceiptMove,
	ORDER_CHANGE_STALE_HOURS,
	OrderVersionExpectation
} from '../order.types';
import { OrderChangeAction } from '../order-change-action/order-change-action.entity';
import { OrderChangeActionService } from '../order-change-action/order-change-action.service';
import { OrderCreditLine } from '../order-credit-line/order-credit-line.entity';
import { OrderCreditLineService } from '../order-credit-line/order-credit-line.service';
import { OrderAddress } from '../order-address/order-address.entity';
import { OrderAddressService } from '../order-address/order-address.service';
import { OrderHistoryService } from '../order-history/order-history.service';
import { scopeOfOrderRow } from '../order-history/order-row-scope';
import { OrderLine } from '../order-line/order-line.entity';
import { OrderLineService } from '../order-line/order-line.service';
import { OrderLineFulfillmentService } from '../order-line-fulfillment/order-line-fulfillment.service';
import { OrderShippingMethod } from '../order-shipping-method/order-shipping-method.entity';
import { OrderShippingMethodService } from '../order-shipping-method/order-shipping-method.service';
import { OrderTransaction } from '../order-transaction/order-transaction.entity';
import { OrderTransactionService } from '../order-transaction/order-transaction.service';
import { OrderTotalsService } from '../order-totals/order-totals.service';
import { OrderUnitOfWork, inOwnUnitOfWork } from '../order-totals/order-unit-of-work';
import { Order } from '../order/order.entity';
import { MikroOrmOrderRepository } from '../order/repository/mikro-orm-order.repository';
import { TypeOrmOrderRepository } from '../order/repository/type-orm-order.repository';
import { ORDER_CHANGE_ACTION_TYPES, ORDER_CHANGE_TYPES, assertEnumMember } from '../graphql/filters';
import { OrderCrudService } from '../order-crud.service';
import { ORDER_ADDRESS_REFERENCES, ORDER_LINE_REFERENCES, ORDER_SHIPPING_METHOD_REFERENCES } from '../order.references';

/**
 * How many stale changes one read of the staleness sweep returns, and how many one run examines.
 *
 * **The sweep read every change the installation had ever recorded, every hour.** It asked for the whole
 * `order_change` table — every tenant's, with no status and no age in the statement — and filtered for
 * the stale ones in memory, so its cost grew with the history of the table rather than with the work it
 * had to do. The statement now names what it wants: the two statuses that still hold a slot, older than
 * the window, a page at a time in id order; and a run stops after `ORDER_CHANGE_SWEEP_LIMIT` of them, so
 * an unusual backlog is worked through over a few hourly runs rather than in one run of unbounded length.
 */
export const ORDER_CHANGE_SWEEP_BATCH_SIZE = 100;

/** The most stale changes one run of the sweep examines. See {@link ORDER_CHANGE_SWEEP_BATCH_SIZE}. */
export const ORDER_CHANGE_SWEEP_LIMIT = 1000;

/** The statuses that occupy an order's exclusivity slot. */
const NON_TERMINAL_STATUSES = [
	OrderChangeStatus.PENDING,
	OrderChangeStatus.REQUESTED,
	OrderChangeStatus.CONFIRMED
];

/**
 * The actions whose effect is applied by the package that owns the concept they touch.
 *
 * This package records the action, validates it, and applies everything that belongs to the order
 * itself. A fulfilment, a stock transfer, a promotion redemption and a received return belong to the
 * fulfilment, inventory, promotion and returns packages: applying them here would be this package
 * reaching into another domain's rows, and ignoring them silently would be worse — an operator would
 * believe a shipment had been created. They are therefore refused, with the owning package named.
 */
const DELEGATED_ACTIONS: Partial<Record<OrderChangeActionType, string>> = {
	[OrderChangeActionType.FULFILLMENT_CREATE]: '@gauzy/plugin-fulfillment',
	[OrderChangeActionType.TRANSFER_CREATE]: '@gauzy/plugin-inventory',
	[OrderChangeActionType.PROMOTION_ADD]: '@gauzy/plugin-promotion',
	[OrderChangeActionType.PROMOTION_REMOVE]: '@gauzy/plugin-promotion',
	[OrderChangeActionType.RECEIVE_RETURN_ITEM]: '@gauzy/plugin-returns'
};

/** The members of an address that say whose it is. An action states an address; its change decides these. */
const ADDRESS_OWNERSHIP_MEMBERS: readonly string[] = [
	'id',
	'order',
	'orderId',
	'tenant',
	'tenantId',
	'organization',
	'organizationId'
];

/**
 * Post-placement modifications of an order.
 *
 * **The exclusivity rule** is enforced here rather than only in the database, so two concurrent requests
 * cannot both pass a read-then-write check: creating a change first asks whether a non-terminal change
 * already exists for the order, and the partial unique index in the migration is the database-side
 * expression of the same rule on the dialects that support one.
 *
 * **A change is applied atomically.** Its actions are validated as a set before any of them runs, then
 * applied in `ordering` sequence, and only then does the change move to `APPLIED` and the order's
 * version and totals move with it. A change that cannot be applied leaves the order untouched.
 *
 * **Every write of a change row happens inside a write of the order**, and the order's version is what
 * predicated it: a change is part of the aggregate the order's version describes, so the caller states
 * the version of the *order* it read — as an `If-Match` header, or as the `version` argument of a
 * mutation — and the statement that checks and increments that version is the order's own conditional
 * update. The change carries no version of its own: the `version` column on this row is the order
 * version the change produces, which is a different fact, and one lock per fact is the rule.
 */
@Injectable()
export class OrderChangeService extends OrderCrudService<OrderChange> {
	private readonly logger = new Logger(OrderChangeService.name);

	/**
	 * Where the next run of the staleness sweep picks up, when the last one stopped at its limit.
	 *
	 * A run is bounded, and a change it cannot cancel stays in the set it reads. Were every run to start
	 * at the lowest id, a backlog of `limit` changes that fail every time — the changes of soft-deleted
	 * orders, say — would be all any run ever reached, and every stale change behind them would keep its
	 * order locked: the starvation the per-change isolation exists to end, moved one level up. So a run
	 * that stops at its limit leaves the last id it examined here, the next run reads on from it, and a
	 * run that reaches the end of the set clears it, so the one after starts over and sees again what
	 * became stale behind it in the meantime. Kept in memory on purpose: it is a position, not a fact,
	 * and a process that restarts losing it only costs one run starting from the beginning.
	 */
	private staleSweepResumeAfter: ID | undefined;

	constructor(
		readonly typeOrmOrderChangeRepository: TypeOrmOrderChangeRepository,
		readonly mikroOrmOrderChangeRepository: MikroOrmOrderChangeRepository,
		private readonly typeOrmOrderRepository: TypeOrmOrderRepository,
		private readonly actionService: OrderChangeActionService,
		private readonly lineService: OrderLineService,
		private readonly shippingMethodService: OrderShippingMethodService,
		private readonly addressService: OrderAddressService,
		private readonly creditLineService: OrderCreditLineService,
		private readonly transactionService: OrderTransactionService,
		private readonly historyService: OrderHistoryService,
		private readonly totalsService: OrderTotalsService,
		/**
		 * The one writer of the order line counters a change moves rather than sets. `ITEM_RETURN`,
		 * `DISMISS_ITEM_RETURN` and `WRITE_OFF_ITEM` move them through its single relative statement, the
		 * statement the returns flow moves the requested and received counters by.
		 */
		private readonly lineCounters: OrderLineFulfillmentService,
		/**
		 * The order row as MikroORM maps it, which is where the order a change decides against is read from
		 * when that ORM is configured (see {@link readOrder}).
		 */
		private readonly mikroOrmOrderRepository: MikroOrmOrderRepository,
		/**
		 * The persistence context each change the staleness sweep cancels runs in. Optional so a service
		 * constructed by hand behaves as it always did, which is the TypeORM behaviour; the module always
		 * supplies it.
		 */
		@Optional() private readonly unitOfWork?: OrderUnitOfWork
	) {
		super(typeOrmOrderChangeRepository, mikroOrmOrderChangeRepository);
	}

	/**
	 * Writes fields onto a change under the version of the order it belongs to.
	 *
	 * A change carries no version of its own: every write to it happens inside a write of the order, and
	 * the order's version is the one a caller states and the one the conditional update checks. The
	 * change is read first because the request names it and not the order — the route takes `:id`, which
	 * is the change — so the aggregate the version belongs to is discovered here rather than in a guard.
	 *
	 * @param changeId The change.
	 * @param changes The fields to write.
	 * @param expectation The version the caller read the order at.
	 * @returns The change, as written.
	 */
	public async commitChange(
		changeId: ID,
		changes: DeepPartial<OrderChange>,
		expectation: OrderVersionExpectation = ANY_ORDER_VERSION
	): Promise<OrderChange> {
		const change = await this.loadChange(changeId);

		await this.writeUnderOrderVersion(change, changes, 'CHANGE_UPDATED', expectation);

		return this.findOneByIdString(change.id);
	}

	/**
	 * Writes a change's own columns under the version of the order it belongs to.
	 *
	 * The order's write is made **first**, so a caller that read an order which has moved on is refused
	 * before anything about the change is written, and it is the only version-predicated statement of
	 * the pair — a change is part of what the order's version describes, so a lock on this row would be a
	 * second answer to the question the order's version already answers.
	 *
	 * The change's own write is addressed by its id, which the tenant-aware update scopes by the caller's
	 * tenant on a request. It is **not** addressed by an object naming the change's tenancy, although that
	 * reads as the stricter form: the object form pre-reads through `findOneByWhereOptions`, which builds
	 * its tenant criteria from the current user without checking there is one — so on the staleness sweep,
	 * where there is none, it would throw before the write and no stale change could be cancelled. With no
	 * request the id is the one this call just read the row by, so it names that row and nothing else.
	 *
	 * @param change The change, already loaded.
	 * @param changes The fields to write.
	 * @param reason Why the order's version moved, recorded on the summary row.
	 * @param expectation The version the caller read the order at.
	 */
	private async writeUnderOrderVersion(
		change: OrderChange,
		changes: DeepPartial<OrderChange>,
		reason: string,
		expectation: OrderVersionExpectation
	): Promise<void> {
		await this.totalsService.recompute(change.orderId, reason, { expectation });

		await this.update(change.id, changes as any);
	}

	/**
	 * Refuses a write whose stated version the order has already moved past.
	 *
	 * The version-predicated write decides the same question again and is still the authority — the
	 * comparison and the write are one statement there, which is what makes the guarantee. What it
	 * cannot do is answer *first* when the operation has children to write: `confirm` applies every
	 * action before it reaches `recompute`, so a caller whose expectation no longer holds was answered
	 * `409` with its change already applied. Asking here, before the first action, means such a request
	 * applies nothing.
	 *
	 * What this cannot do is close the window against a writer that commits in between — nothing short
	 * of one transaction could — but a request refused for the version it stated has written nothing.
	 *
	 * @param orderId The order the write is predicated on.
	 * @param expectation What the caller stated.
	 * @throws ApiException with `ENTITY_VERSION_CONFLICT` when the order has moved on.
	 */
	private async assertOrderExpectationHolds(orderId: ID, expectation: OrderVersionExpectation): Promise<void> {
		const order = await this.readOrder(orderId);
		const actual = parseEntityVersion((order as { version?: unknown } | null)?.version);

		// A missing row and a row with no usable version are both left to the conditional write: it is
		// what reports a missing record, and it pins the stated version when the row carries none.
		if (!order || actual === null || matchesExpectation(expectation, actual)) {
			return;
		}

		throw new ApiException(
			HttpStatus.CONFLICT,
			ApiErrorCode.ENTITY_VERSION_CONFLICT,
			'The order changed since you read it. Read it again and reapply your change.',
			{
				expectedVersion: expectation.wildcard ? actual : expectation.versions[0],
				actualVersion: actual
			}
		);
	}

	/**
	 * Reads the order a change decides against, through the configured ORM and in the caller's scope.
	 *
	 * **Through the configured ORM**, because the order's own columns are mapped by that ORM alone:
	 * `@MultiORMColumn` registers the active ORM's decorator and nothing else, so under `DB_ORM=mikro-orm`
	 * the TypeORM entity for `order` carries its base columns and a read through the TypeORM repository
	 * answers a row with no version, no status and no currency. The three reads this service makes all
	 * went through that repository, so under MikroORM a confirmation stated against a version the order had
	 * moved past passed the check made before its first action, a change was accepted against an archived
	 * order with a version of `NaN`, and a credit was written with no currency.
	 *
	 * **In the caller's scope**, because the order is named by an identifier the caller supplied: a read by
	 * id alone found another organization's order, which a change could then be opened against. The scope
	 * is the credential's tenant and organization, and a member the credential does not state is left out
	 * rather than set to `undefined` — the two ORMs read a present-but-undefined criterion differently — so
	 * a path with no request behind it reads by id exactly as it did.
	 *
	 * @param orderId The order.
	 * @returns The order, or null when it is not the caller's.
	 */
	private async readOrder(orderId: ID): Promise<Order | null> {
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();
		const where = {
			id: orderId,
			...(tenantId ? { tenantId } : {}),
			...(organizationId ? { organizationId } : {})
		};

		if (getORMType() === MultiORMEnum.MikroORM) {
			return (await this.mikroOrmOrderRepository.findOne(where as never)) ?? null;
		}

		return await this.typeOrmOrderRepository.findOne({ where });
	}

	/**
	 * Finds the changes of an order that still hold its exclusivity slot.
	 *
	 * @param orderId The order.
	 * @returns The non-terminal changes, which is at most one.
	 */
	public async findOpenForOrder(orderId: ID): Promise<OrderChange[]> {
		const changes = (await this.findAll({ where: { orderId } })) as IPagination<OrderChange>;

		return changes.items.filter((change: OrderChange) => NON_TERMINAL_STATUSES.includes(change.status));
	}

	/**
	 * Creates a change, or refuses when the order already has one in flight.
	 *
	 * @param entity The change, with its actions.
	 * @returns The created change, with its actions persisted in submission order.
	 */
	public async create(entity: DeepPartial<OrderChange>): Promise<OrderChange> {
		// What the change and its actions are has to be one of the kinds the columns carry, refused before
		// anything is read (R2-G24): `requestOrderEdit` declares both as `String`, so a value outside the
		// enumeration reached the varchar columns — a database error past their length, a stored row that the
		// apply step could not interpret below it. The REST body validates the same with `@IsEnum`.
		assertEnumMember(entity.changeType, ORDER_CHANGE_TYPES, 'changeType', 'ORDER_CHANGE_TYPE_INVALID');

		for (const action of (entity as { actions?: DeepPartial<OrderChangeAction>[] }).actions ?? []) {
			assertEnumMember(action?.action, ORDER_CHANGE_ACTION_TYPES, 'action', 'ORDER_CHANGE_ACTION_INVALID');
		}

		const orderId = entity.orderId as ID;
		const order = await this.readOrder(orderId);

		if (!order) {
			throw new NotFoundException(`ORDER_NOT_FOUND: no order exists with id ${orderId}.`);
		}

		if (order.status === OrderStatus.ARCHIVED) {
			throw new BadRequestException('ORDER_ARCHIVED: an archived order is read-only.');
		}

		const open = await this.findOpenForOrder(orderId);

		if (open.length > 0) {
			throw new BadRequestException({
				message: 'Another change is already in progress on this order.',
				code: 'ORDER_CHANGE_IN_PROGRESS',
				details: { changeId: open[0].id, status: open[0].status, requestedAt: open[0].requestedAt }
			});
		}

		const actions = (entity as { actions?: DeepPartial<OrderChangeAction>[] }).actions ?? [];

		this.validateActions(actions as OrderChangeAction[]);
		await this.assertActionReferences(actions as OrderChangeAction[]);

		// A return, a claim, an exchange and a credit ask for a decision; a plain edit by a staff member
		// who holds the permission does not.
		const requiresApproval =
			entity.changeType !== OrderChangeType.EDIT || Boolean(entity.metadata?.['requireApproval']);

		const change = await super.create({
			...entity,
			status: requiresApproval ? OrderChangeStatus.REQUESTED : OrderChangeStatus.PENDING,
			version: Number(order.version) + 1,
			requestedAt: new Date()
		} as DeepPartial<OrderChange>);

		let ordering = 0;

		for (const action of actions) {
			await this.actionService.create({
				...action,
				changeId: change.id,
				ordering: ordering++,
				applied: false
			} as DeepPartial<OrderChangeAction>);
		}

		await this.historyService.record(
			orderId,
			'CHANGE_REQUESTED',
			'A change was requested',
			{ changeId: change.id, changeType: change.changeType },
			scopeOfOrderRow(change)
		);

		return this.findOneByIdString(change.id, { relations: ['actions'] });
	}

	/**
	 * Applies a change.
	 *
	 * The change's own columns are written plainly and the order's write is the version-predicated one,
	 * because the order's version is the aggregate's lock: a caller that read an order which has moved on
	 * is refused by that statement rather than by a lock on this row. The change's status is written
	 * first, so a confirmation raced by another writer fails closed — a retry is refused as an already
	 * applied change rather than re-running the actions — and the idempotency key the route requires is
	 * what makes the retry a replay of the first answer instead.
	 *
	 * @param changeId The change.
	 * @param expectation The version the caller read the order at.
	 * @returns The change, now `APPLIED`, and the order it moved.
	 */
	public async confirm(
		changeId: ID,
		expectation: OrderVersionExpectation = ANY_ORDER_VERSION
	): Promise<{ change: OrderChange; order: unknown }> {
		const change = await this.findOneByIdString(changeId, { relations: ['actions'] });

		if (!change) {
			throw new NotFoundException(`ORDER_CHANGE_NOT_FOUND: no change exists with id ${changeId}.`);
		}

		if (change.status === OrderChangeStatus.APPLIED) {
			throw new BadRequestException('ORDER_CHANGE_ALREADY_APPLIED: this change has already been applied.');
		}

		if (![OrderChangeStatus.PENDING, OrderChangeStatus.REQUESTED].includes(change.status)) {
			throw new BadRequestException(
				`ORDER_CHANGE_NOT_APPLICABLE: a ${change.status} change cannot be applied.`
			);
		}

		const actions = [...(change.actions ?? [])].sort(
			(left: OrderChangeAction, right: OrderChangeAction) => left.ordering - right.ordering
		);

		// Before a single action is applied, not after: the version-predicated write below is still the
		// authority, but it runs once everything has been applied, so a caller whose expectation no
		// longer holds would otherwise be refused with its change already applied.
		await this.assertOrderExpectationHolds(change.orderId, expectation);
		await this.assertActionReferences(actions);
		await this.assertActionsApplicable(change, actions);

		for (const action of actions) {
			await this.applyAction(change, action);
			await this.actionService.update(action.id, { applied: true, appliedAt: new Date() } as any);
		}

		await this.update(change.id, {
			status: OrderChangeStatus.APPLIED,
			confirmedAt: new Date(),
			priceChange: await this.priceChangeOf(change)
		} as any);

		await this.historyService.record(
			change.orderId,
			'CHANGE_CONFIRMED',
			'A change was applied',
			{ changeId: change.id, changeType: change.changeType },
			scopeOfOrderRow(change)
		);

		// The one version-predicated write of this operation, and the one statement that increments the
		// order's version. The columns the change states about the order itself ride it: a property
		// written on its own would be a second write of the same row, judged by nothing.
		const order = await this.totalsService.recompute(change.orderId, 'CHANGE_CONFIRMED', {
			expectation,
			patch: this.orderPropertiesOf(actions)
		});

		return { change: await this.findOneByIdString(change.id, { relations: ['actions'] }), order };
	}

	/**
	 * Declines a change. Nothing it described is applied, and the exclusivity slot is released.
	 *
	 * @param changeId The change.
	 * @param reason Why it was declined.
	 * @param expectation The version the caller read the order at.
	 * @returns The declined change.
	 */
	public async decline(
		changeId: ID,
		reason?: string,
		expectation: OrderVersionExpectation = ANY_ORDER_VERSION
	): Promise<OrderChange> {
		const change = await this.loadChange(changeId);

		if (!NON_TERMINAL_STATUSES.includes(change.status)) {
			throw new BadRequestException(
				`ORDER_CHANGE_NOT_APPLICABLE: a ${change.status} change cannot be declined.`
			);
		}

		await this.writeUnderOrderVersion(
			change,
			{
				status: OrderChangeStatus.DECLINED,
				declinedAt: new Date(),
				metadata: { ...(change.metadata ?? {}), declineReason: reason }
			},
			'CHANGE_DECLINED',
			expectation
		);
		await this.historyService.record(
			change.orderId,
			'CHANGE_DECLINED',
			'A change was declined',
			{ changeId: change.id, reason },
			scopeOfOrderRow(change)
		);

		return this.findOneByIdString(change.id);
	}

	/**
	 * Cancels a change that has not been applied.
	 *
	 * @param changeId The change.
	 * @param reason Why it was cancelled.
	 * @param expectation The version the caller read the order at.
	 * @returns The cancelled change.
	 */
	public async cancel(
		changeId: ID,
		reason?: string,
		expectation: OrderVersionExpectation = ANY_ORDER_VERSION
	): Promise<OrderChange> {
		const change = await this.loadChange(changeId);

		if (!NON_TERMINAL_STATUSES.includes(change.status)) {
			throw new BadRequestException(
				`ORDER_CHANGE_NOT_APPLICABLE: a ${change.status} change cannot be cancelled.`
			);
		}

		await this.writeUnderOrderVersion(
			change,
			{
				status: OrderChangeStatus.CANCELED,
				canceledAt: new Date(),
				metadata: { ...(change.metadata ?? {}), cancelReason: reason }
			},
			'CHANGE_CANCELED',
			expectation
		);
		// The entry carries the change's tenancy — which is its order's — because the staleness sweep
		// reaches this line with no request behind it, and the timeline of an order is read in the
		// order's tenant.
		await this.historyService.record(
			change.orderId,
			'CHANGE_CANCELED',
			'A change was cancelled',
			{ changeId: change.id, reason },
			scopeOfOrderRow(change)
		);

		return this.findOneByIdString(change.id);
	}

	/**
	 * Cancels every change that has sat unapplied for longer than the configured window.
	 *
	 * **This is the only thing that gives an order's exclusivity slot back.** An open change occupies
	 * it, `create` refuses a second one while it stands, and no other path closes a change nobody acted
	 * on — so the sweep is what keeps one operator's abandoned request from keeping every later change
	 * out of the order for ever. It is called by the scheduled entry that states the window's cost
	 * (`OrderChangeStalenessScheduler`), and the window itself is {@link ORDER_CHANGE_STALE_HOURS},
	 * stated once so the job and this method cannot come to disagree about it.
	 *
	 * **The age is read from `requestedAt` and falls back to `createdAt`.** `create` always states
	 * `requestedAt`, so the fallback is not a live path — but the column is nullable, and a row that
	 * reached the table by a path the write path does not guard, an import or a data fix applied by
	 * hand, would otherwise be skipped by the sweep for ever and hold its order exactly as an
	 * abandoned request does. The fallback is the second arm of the statement's own predicate.
	 *
	 * **The statement names what it wants, and a run is bounded.** Only the changes that still hold a
	 * slot and are older than the window are read, a page at a time in id order, and a run examines at
	 * most `limit` of them — see {@link ORDER_CHANGE_SWEEP_BATCH_SIZE} for what the sweep read before.
	 *
	 * **One change that cannot be cancelled does not hold up the rest.** Each cancellation runs on its
	 * own, in a persistence context of its own, and a failure is logged and passed over: a change whose
	 * order was soft-deleted is refused `ORDER_NOT_FOUND` by the recomputation, and when that refusal
	 * escaped the loop it ended the sweep — every run, every hour — so every stale change after it in the
	 * table kept its order locked for as long as that one row existed. The page is keyed on the id, so a
	 * change that failed is behind the next read rather than in front of it, and a run that stops at its
	 * limit hands the next run the id it stopped at, so a backlog of changes that fail every time cannot
	 * fill every run either (see {@link staleSweepResumeAfter}).
	 *
	 * @param staleChangeHours How long a change may sit before it is stale.
	 * @param limit The most stale changes one run examines.
	 * @param batchSize How many stale changes one read returns.
	 * @returns The ids of the changes that were cancelled.
	 */
	public async cancelStaleChanges(
		staleChangeHours = ORDER_CHANGE_STALE_HOURS,
		limit = ORDER_CHANGE_SWEEP_LIMIT,
		batchSize = ORDER_CHANGE_SWEEP_BATCH_SIZE
	): Promise<ID[]> {
		const cutoff = new Date(Date.now() - staleChangeHours * 60 * 60 * 1000);
		const cancelled: ID[] = [];
		let examined = 0;
		let after: ID | undefined = this.staleSweepResumeAfter;
		let reachedEnd = false;

		while (examined < limit) {
			const take = Math.max(1, Math.min(Math.floor(batchSize), limit - examined));
			const page = await inOwnUnitOfWork(this.unitOfWork, () => this.staleChangesAfter(cutoff, after, take));

			for (const change of page) {
				examined++;

				try {
					await inOwnUnitOfWork(this.unitOfWork, () => this.cancel(change.id, 'STALE_CHANGE_CLEANUP'));
					cancelled.push(change.id);
				} catch (error) {
					this.logger.warn(
						`The stale change ${change.id} on order ${change.orderId} could not be cancelled and is left ` +
							`for the next run: ${describe(error)}`
					);
				}
			}

			const last = page[page.length - 1]?.id;

			// A short page is the last one; a page that did not move past where it started would be read
			// again for ever, so it ends the run too.
			if (page.length < take || !last || last === after) {
				reachedEnd = true;
				break;
			}

			after = last;
		}

		// A run that stopped at its limit is resumed where it stopped; one that read to the end of the set
		// lets the next run start over.
		this.staleSweepResumeAfter = reachedEnd ? undefined : after;

		return cancelled;
	}

	/**
	 * One page of the changes the staleness sweep has to cancel.
	 *
	 * Two arms, one statement: a change asked for before the cutoff, and a change with no request stamp
	 * that was created before it. A row with neither stamp matches neither and is never swept — there is
	 * no age to judge it by, and cancelling a change on no evidence would release a slot a caller may
	 * still be using.
	 *
	 * @param cutoff The instant a change has to be older than.
	 * @param after The last id the previous page answered, when there was one.
	 * @param take The page size.
	 * @returns The page, in id order.
	 */
	private async staleChangesAfter(cutoff: Date, after: ID | undefined, take: number): Promise<OrderChange[]> {
		const open = {
			status: In([OrderChangeStatus.PENDING, OrderChangeStatus.REQUESTED]),
			...(after ? { id: MoreThan(after) } : {})
		};

		return this.find({
			where: [
				{ ...open, requestedAt: LessThanOrEqual(cutoff) },
				{ ...open, requestedAt: IsNull(), createdAt: LessThanOrEqual(cutoff) }
			],
			order: { id: 'ASC' },
			take
		} as any);
	}

	/**
	 * Validates a change's actions as a set, before any of them runs.
	 *
	 * The order matters: a fulfilment must not reference a line that a later removal deletes, and an
	 * action this package does not own must be refused rather than skipped.
	 *
	 * @param actions The actions, in submission order.
	 */
	private validateActions(actions: readonly OrderChangeAction[]): void {
		if (actions.length === 0) {
			throw new BadRequestException('ORDER_CHANGE_EMPTY: a change needs at least one action.');
		}

		const removedReferences = new Set(
			actions
				.filter((action) => action.action === OrderChangeActionType.ITEM_REMOVE)
				.map((action) => action.referenceId)
				.filter(Boolean)
		);

		for (const action of actions) {
			// The set is checked for self-contradiction before the owner of an action is consulted: a
			// change that removes a line and fulfils the same line cannot be honoured by anybody, and
			// saying so is more use to the caller than the delegation refusal it would otherwise get.
			if (
				action.action === OrderChangeActionType.FULFILLMENT_CREATE &&
				action.referenceId &&
				removedReferences.has(action.referenceId)
			) {
				throw new BadRequestException({
					message: 'A fulfilment cannot reference a line that the same change removes.',
					code: 'ORDER_CHANGE_ACTIONS_INCONSISTENT',
					details: { orderLineId: action.referenceId }
				});
			}

			const owner = DELEGATED_ACTIONS[action.action];

			if (owner) {
				throw new BadRequestException({
					message: `The ${action.action} action is applied by ${owner}, which is not installed alongside this package.`,
					code: 'ORDER_CHANGE_ACTION_NOT_SUPPORTED',
					details: { action: action.action, owner }
				});
			}
		}
	}

	/**
	 * Applies one action.
	 *
	 * @param change The change the action belongs to.
	 * @param action The action.
	 */
	private async applyAction(change: OrderChange, action: OrderChangeAction): Promise<void> {
		const details = (action.details ?? {}) as Record<string, any>;

		switch (action.action) {
			case OrderChangeActionType.ITEM_ADD:
				await this.lineService.create({
					orderId: change.orderId,
					productId: details['productId'],
					variantId: details['variantId'],
					sellerId: details['sellerId'],
					title: details['title'] ?? 'Item',
					sku: details['sku'],
					quantity: details['quantity'] ?? 1,
					unitPrice: details['unitPrice'] ?? 0,
					originalUnitPrice: details['unitPrice'] ?? 0,
					isTaxInclusive: details['isTaxInclusive'] ?? false,
					taxCategoryId: details['taxCategoryId'],
					position: details['position'] ?? 0,
					warehouseId: details['warehouseId'],
					note: details['note'],
					metadata: details['metadata']
				} as DeepPartial<OrderLine>);
				break;

			case OrderChangeActionType.ITEM_UPDATE: {
				const line = await this.loadLine(change.orderId, action.referenceId ?? details['orderLineId']);
				const changes: Record<string, unknown> = {};

				for (const field of ['quantity', 'unitPrice', 'note', 'warehouseId']) {
					if (details[field] !== undefined) {
						changes[field] = details[field];
					}
				}

				// A line is not cut below what has already moved against it (review R3-14); see `flooredQuantity`.
				if (changes['quantity'] !== undefined) {
					changes['quantity'] = this.flooredQuantity(line, changes['quantity']);
				}

				await this.lineService.update(line.id, changes as any);
				break;
			}

			case OrderChangeActionType.ITEM_REMOVE: {
				const line = await this.loadLine(change.orderId, action.referenceId ?? details['orderLineId']);

				if (Number(line.fulfilledQuantity) > 0) {
					throw new BadRequestException({
						message: 'A line that has been fulfilled cannot be removed.',
						code: 'ORDER_CHANGE_NOT_APPLICABLE',
						details: { orderLineId: line.id, fulfilledQuantity: line.fulfilledQuantity }
					});
				}

				await this.lineService.delete(line.id);
				break;
			}

			case OrderChangeActionType.SHIPPING_ADD:
				await this.shippingMethodService.create({
					orderId: change.orderId,
					shippingOptionId: details['shippingOptionId'],
					name: details['name'] ?? 'Shipping',
					amount: details['amount'] ?? 0,
					isTaxInclusive: details['isTaxInclusive'] ?? false,
					taxCategoryId: details['taxCategoryId'],
					data: details['data'],
					position: details['position'] ?? 0
				} as DeepPartial<OrderShippingMethod>);
				break;

			case OrderChangeActionType.SHIPPING_UPDATE: {
				const method = await this.loadShippingMethod(
					change.orderId,
					action.referenceId ?? details['orderShippingMethodId']
				);

				await this.shippingMethodService.update(method.id, {
					amount: details['amount'] ?? method.amount,
					name: details['name'] ?? method.name
				} as any);
				break;
			}

			case OrderChangeActionType.SHIPPING_REMOVE: {
				const method = await this.loadShippingMethod(
					change.orderId,
					action.referenceId ?? details['orderShippingMethodId']
				);

				await this.shippingMethodService.delete(method.id);
				break;
			}

			case OrderChangeActionType.ADDRESS_UPDATE: {
				const type = (details['type'] ?? AddressType.SHIPPING) as AddressType;
				const address = statedAddressOf(details['address']);
				const existing = ((await this.addressService.findAll({
					where: { orderId: change.orderId, type }
				})) as IPagination<OrderAddress>).items[0];

				if (existing) {
					await this.addressService.update(existing.id, address as any);
				} else {
					await this.addressService.create({
						orderId: change.orderId,
						type,
						...address
					} as DeepPartial<OrderAddress>);
				}
				break;
			}

			case OrderChangeActionType.CREDIT_LINE_ADD: {
				const amount = Number(details['amount'] ?? action.amount ?? 0);
				const order = await this.readOrder(change.orderId);

				await this.creditLineService.create({
					orderId: change.orderId,
					version: Number(order?.version ?? 1) + 1,
					referenceType: details['referenceType'],
					referenceId: details['referenceId'],
					amount,
					currency: order?.currency,
					description: details['description']
				} as DeepPartial<OrderCreditLine>);

				// A credit settles part of the balance without money moving, so it is also a ledger row:
				// the row records the movement, and the credit line below is what reduces what the
				// customer owes. The sign is the ledger's own convention — `CREDIT` is money given
				// back, never money received (doc 10 §8.6) — which is what keeps the credit counted
				// **once**: `creditTotal` is the sum of the credit lines (doc 07 §6.1 step 11) while
				// `paidTotal` sums only positive rows of the paid kinds (step 12). A positive row here
				// would be subtracted a second time by `outstandingTotal` (step 14).
				await this.transactionService.create({
					orderId: change.orderId,
					amount: -amount,
					currency: order?.currency,
					type: OrderTransactionType.CREDIT,
					referenceType: details['referenceType'] ?? 'credit_line',
					referenceId: details['referenceId'],
					description: details['description'] ?? 'Credit applied',
					occurredAt: new Date()
				} as DeepPartial<OrderTransaction>);
				break;
			}

			case OrderChangeActionType.UPDATE_ORDER_PROPERTIES:
				// Written with the totals, by the one version-predicated write of the order aggregate:
				// `orderPropertiesOf` folds every action of this kind into that write's patch.
				break;

			case OrderChangeActionType.NOTE_ADD:
				await this.historyService.record(
					change.orderId,
					'NOTE_ADDED',
					details['title'] ?? 'Note added',
					{ description: details['description'], visibleToCustomer: details['isVisibleToCustomer'] },
					scopeOfOrderRow(change)
				);
				break;

			case OrderChangeActionType.ITEM_RETURN:
				await this.lineCounters.recordReturnRequest(change.orderId, [this.counterMove(action, details)]);
				break;

			case OrderChangeActionType.DISMISS_ITEM_RETURN:
				await this.lineCounters.recordReturnDismissal(change.orderId, [this.counterMove(action, details)]);
				break;

			case OrderChangeActionType.WRITE_OFF_ITEM:
				await this.lineCounters.recordWriteOff(change.orderId, [this.counterMove(action, details)]);
				break;

			default:
				throw new BadRequestException({
					message: `The ${action.action} action has no handler in this package.`,
					code: 'ORDER_CHANGE_ACTION_NOT_SUPPORTED',
					details: { action: action.action }
				});
		}
	}

	/**
	 * The order's own columns a change states, folded into one patch.
	 *
	 * Only the fields a placed order may still change are read: everything else about an order is a
	 * ledger or a cache, and a change that named one of those would be this package editing a fact the
	 * writer that owns it is responsible for. Several actions of the same kind fold in application
	 * order, so the last statement of a field is the one that lands — which is what applying them in
	 * sequence would have produced.
	 *
	 * @param actions The change's actions, in application order.
	 * @returns The columns to write with the totals.
	 */
	private orderPropertiesOf(actions: readonly OrderChangeAction[]): Record<string, unknown> {
		const changes: Record<string, unknown> = {};

		for (const action of actions) {
			if (action.action !== OrderChangeActionType.UPDATE_ORDER_PROPERTIES) {
				continue;
			}

			const details = (action.details ?? {}) as Record<string, any>;

			for (const field of ['email', 'phone', 'locale', 'note', 'metadata']) {
				if (details[field] !== undefined) {
					changes[field] = details[field];
				}
			}
		}

		return changes;
	}

	/**
	 * The move of one order line counter an action states.
	 *
	 * **The counter is moved, never set, and by one statement the database serialises.** The change used to
	 * read the line, add the action's quantity to what it read and write the sum back — which is a lost
	 * update: two moves of one line that both read before either wrote left the line holding one of them,
	 * and on `returnRequestedQuantity` the move it overwrote could be the returns flow's own, which moves
	 * that counter by a single relative statement exactly so that it cannot be lost. The action is now handed
	 * to that statement (`OrderLineFulfillmentService`): the addition, the floor at zero and the write are one
	 * `UPDATE`, predicated on the order, its tenant and its organization, and a move that would take the
	 * counter below zero changes no row and is refused.
	 *
	 * The line reference is checked here rather than left to the statement, so an action that names none is
	 * refused with the code this service has always given it. The quantity is read as it always was — a
	 * figure's exact digits, and anything that is not a figure as zero, which moves nothing — and the
	 * statement reads it at the column's scale, refusing a digit the column cannot hold rather than rounding
	 * the move.
	 *
	 * @param action The action.
	 * @param details The action's details.
	 * @returns The move, stated as the counter's writer takes it.
	 * @throws BadRequestException when the action names no line.
	 */
	private counterMove(action: OrderChangeAction, details: Record<string, any>): IOrderLineReceiptMove {
		const orderLineId = (action.referenceId ?? details['orderLineId']) as ID;

		if (!orderLineId) {
			throw new BadRequestException('ORDER_CHANGE_ACTION_INVALID: the action needs a line reference.');
		}

		return { orderLineId, quantityDelta: this.decimalOf(details['quantity']) };
	}

	/**
	 * The money effect of a change, taken from its actions' own amounts.
	 *
	 * The actions are summed on their digits rather than with `+`: a change made of several priced
	 * actions is exactly the case where a floating point accumulation lands a cent beside the figure an
	 * operator reconciles the change against, and `priceChange` is a money column like any other.
	 *
	 * @param change The change.
	 * @returns The net delta, recorded on the change so an operator can see it without replaying the
	 * actions.
	 */
	private async priceChangeOf(change: OrderChange): Promise<number> {
		const actions = (await this.actionService.findAll({
			where: { changeId: change.id }
		})) as IPagination<OrderChangeAction>;

		return Number(
			actions.items.reduce<string>(
				(total: string, action: OrderChangeAction) => addDecimalStrings(total, this.decimalOf(action.amount)),
				'0'
			)
		);
	}

	/**
	 * One stored figure as the decimal text it is summed on.
	 *
	 * A money or quantity column is a `numeric(20,6)` whose transformer hands the value back as a
	 * `number`, and an action's `details` carry whatever a caller wrote. Both are read here: a number is
	 * rendered in its shortest round-trip form with any exponent laid out in full — the decimal kernel
	 * refuses `'1e-7'` rather than guessing at it — and text is passed through untouched, because
	 * re-rendering digits through a double is the step that loses them. Anything that is not a figure at
	 * all is zero, which is what an absent `details.quantity` has always meant on this path.
	 *
	 * @param value The figure, as a column or a caller stated it.
	 * @returns The figure as exact decimal text.
	 */
	private decimalOf(value: unknown): string {
		const text = typeof value === 'number' ? String(value) : `${value ?? ''}`.trim();

		if (text === '' || !/^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(text)) {
			return '0';
		}

		const match = /^([+-]?)(\d*)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);

		if (!match) {
			return text;
		}

		const [, sign, whole = '', fraction = '', exponentText] = match;
		const digits = `${whole || '0'}${fraction}`;
		const point = (whole || '0').length + Number(exponentText);

		if (point <= 0) {
			return `${sign}0.${'0'.repeat(-point)}${digits}`;
		}

		if (point >= digits.length) {
			return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
		}

		return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
	}

	/**
	 * Loads a change or refuses.
	 *
	 * @param changeId The change.
	 * @returns The change.
	 */
	private async loadChange(changeId: ID): Promise<OrderChange> {
		const change = await this.findOneByIdString(changeId);

		if (!change) {
			throw new NotFoundException(`ORDER_CHANGE_NOT_FOUND: no change exists with id ${changeId}.`);
		}

		return change;
	}

	/**
	 * Loads a line and refuses one that belongs to another order, so a change cannot reach across
	 * aggregates.
	 *
	 * The read is a list query rather than a "find or fail" one: a missing row is this service's own
	 * answer to give, and the generic not-found of a lookup would leave `ORDER_LINE_NOT_FOUND` — the
	 * code the API documents for a line that is not in the order — unreachable (doc 06, 404).
	 *
	 * @param orderId The order.
	 * @param lineId The line.
	 * @returns The line.
	 */
	/**
	 * The quantity an `ITEM_UPDATE` may set on a line, or the refusal (review R3-14).
	 *
	 * A line is not cut below what has already moved against it: the units shipped, the units still invoiced
	 * (invoiced less credited) and the units a return has asked for. `ITEM_REMOVE` refuses a fulfilled line for the
	 * same reason; an update that lowered the quantity under the shipped units billed the order for fewer than left
	 * the building and reported it `FULFILLED`. Exact decimals throughout (`0.4 - 0.1` is not `0.30000000000000004`),
	 * and every figure form `decimalOf` reads - a number, decimal text, an exponent such as `5e-1` - is accepted;
	 * anything that is not a figure is refused rather than read as the zero an absent quantity means.
	 *
	 * @param line The line, as stored.
	 * @param raw The quantity the action states.
	 * @returns The value to write: a number as it was stated, text as the exact decimal it was compared as.
	 * @throws BadRequestException with `ORDER_CHANGE_NOT_APPLICABLE` when the quantity is not a figure or is below the
	 * floor.
	 */
	private flooredQuantity(line: OrderLine, raw: unknown): unknown {
		const counted = (value: unknown) => String(value ?? 0);
		const floor = [
			counted(line.fulfilledQuantity),
			subtractDecimalStrings(counted(line.invoicedQuantity), counted(line.creditedQuantity)),
			counted(line.returnRequestedQuantity)
		].reduce((highest, candidate) => (compareDecimalStrings(candidate, highest) > 0 ? candidate : highest));
		const text = typeof raw === 'number' ? String(raw) : `${raw ?? ''}`.trim();
		const quantity = /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(text)
			? this.decimalOf(text).replace(/^([+-]?)\./, '$10.')
			: null;

		if (quantity !== null && compareDecimalStrings(quantity, floor) >= 0) {
			return typeof raw === 'number' ? raw : quantity;
		}

		throw new BadRequestException({
			message:
				`ORDER_CHANGE_NOT_APPLICABLE: line '${line.id}' cannot be set to ${String(raw)}; ` +
				`${floor} of it has already been shipped, invoiced or asked back.`,
			code: 'ORDER_CHANGE_NOT_APPLICABLE',
			details: {
				orderLineId: line.id,
				quantity: raw,
				minimumQuantity: floor,
				fulfilledQuantity: line.fulfilledQuantity,
				invoicedQuantity: line.invoicedQuantity,
				creditedQuantity: line.creditedQuantity,
				returnRequestedQuantity: line.returnRequestedQuantity
			}
		});
	}

	/**
	 * Refuses, before any action is applied, an `ITEM_UPDATE` whose quantity falls below what has moved against an
	 * existing line (Greptile): the actions are applied one by one, so a refusal raised by a later action used to
	 * leave the earlier ones written to a placed order with no re-derivation. A line the same change adds is checked
	 * when it is applied; it has nothing moved against it.
	 *
	 * @param change The change.
	 * @param actions Its actions, in application order.
	 */
	private async assertActionsApplicable(change: OrderChange, actions: OrderChangeAction[]): Promise<void> {
		// A line an earlier action of the same change touches is left to the check made when the update is applied,
		// on the state those actions leave: an `ITEM_RETURN` of -3 that withdraws a return request can be what makes a
		// following `ITEM_UPDATE` valid (Greptile), and the stored counters would refuse it.
		let touchedEarlier = new Set<ID>();

		for (const action of actions) {
			const details = (action.details ?? {}) as Record<string, unknown>;
			const lineId = (action.referenceId ?? details['orderLineId']) as ID | undefined;

			if (action.action === OrderChangeActionType.ITEM_UPDATE && details['quantity'] !== undefined && lineId) {
				if (!touchedEarlier.has(lineId)) {
					const [line] = await this.lineService.find({ where: { id: lineId } } as any);

					if (line && line.orderId === change.orderId) {
						this.flooredQuantity(line, details['quantity']);
					}
				}
			}

			if (lineId) {
				touchedEarlier.add(lineId);
			}
		}
	}

	/**
	 * Refuses, before any action is applied, one that would write a row naming a product, a variant, a location or any
	 * other row of another tenant. The services that write those rows refuse it too, but by then the earlier actions
	 * of the change are on the order.
	 *
	 * @param actions The actions, in application order.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	private async assertActionReferences(actions: readonly OrderChangeAction[]): Promise<void> {
		const { manager } = this.typeOrmOrderChangeRepository;
		const tenantId = RequestContext.currentTenantId();

		for (const action of actions) {
			const details = (action.details ?? {}) as Record<string, any>;

			switch (action.action) {
				case OrderChangeActionType.ITEM_ADD:
					await assertPlainReferencesNotForeign(manager, details, ORDER_LINE_REFERENCES, tenantId);
					break;

				case OrderChangeActionType.ITEM_UPDATE:
					await assertPlainReferencesNotForeign(
						manager,
						{ warehouseId: details['warehouseId'] },
						ORDER_LINE_REFERENCES,
						tenantId
					);
					break;

				case OrderChangeActionType.SHIPPING_ADD:
					await assertPlainReferencesNotForeign(manager, details, ORDER_SHIPPING_METHOD_REFERENCES, tenantId);
					break;

				case OrderChangeActionType.ADDRESS_UPDATE:
					await assertPlainReferencesNotForeign(
						manager,
						statedAddressOf(details['address']),
						ORDER_ADDRESS_REFERENCES,
						tenantId
					);
					break;
			}
		}
	}

	private async loadLine(orderId: ID, lineId: ID): Promise<OrderLine> {
		if (!lineId) {
			throw new BadRequestException('ORDER_CHANGE_ACTION_INVALID: the action needs a line reference.');
		}

		const [line] = await this.lineService.find({ where: { id: lineId } } as any);

		if (!line || line.orderId !== orderId) {
			throw new NotFoundException(`ORDER_LINE_NOT_FOUND: order ${orderId} has no line ${lineId}.`);
		}

		return line;
	}

	private async loadShippingMethod(orderId: ID, shippingMethodId: ID): Promise<OrderShippingMethod> {
		if (!shippingMethodId) {
			throw new BadRequestException('ORDER_CHANGE_ACTION_INVALID: the action needs a shipping method reference.');
		}

		const [method] = await this.shippingMethodService.find({ where: { id: shippingMethodId } } as any);

		if (!method || method.orderId !== orderId) {
			throw new NotFoundException(
				`ORDER_SHIPPING_METHOD_NOT_FOUND: order ${orderId} has no shipping method ${shippingMethodId}.`
			);
		}

		return method;
	}
}

/**
 * @param stated The address an action carries.
 * @returns The same address without the members that say whose it is: the change's own order decides those.
 */
function statedAddressOf(stated: Record<string, unknown> | undefined): Record<string, unknown> {
	const members = Object.entries(stated ?? {});

	return Object.fromEntries(members.filter(([member]) => !ADDRESS_OWNERSHIP_MEMBERS.includes(member)));
}

/**
 * @param error The failure.
 * @returns The failure as one line, so a log line stays a line.
 */
function describe(error: unknown): string {
	return error instanceof Error ? (error.message.split('\n')[0] ?? error.message) : String(error);
}
