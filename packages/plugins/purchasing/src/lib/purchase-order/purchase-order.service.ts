import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { EntityManager, IsNull } from 'typeorm';
import { DatabaseTypeEnum } from '@gauzy/config';
import { CurrencyCode, DecimalString, ID } from '@gauzy/contracts';
import {
	ApiErrorCode,
	EventOutboxService,
	OrganizationVendor,
	RequestContext,
	readAffectedRows,
	SequenceService,
	User,
	Warehouse,
	assertPlainReferencesNotForeign,
	commitVersionedUpdate
} from '@gauzy/core';
import {
	IPurchaseApprovalPort,
	IPurchaseOrder,
	IPurchaseOrderInput,
	IPurchaseOrderLineInput,
	PURCHASE_ORDER_EDITABLE_STATUSES,
	PURCHASING_APPROVAL,
	PurchaseOrderStatus
} from '../purchasing.types';
import { PURCHASE_ORDER_REFERENCES } from '../purchasing.references';
import { isAtLeastQuantity, sumQuantity, toQuantityUnits } from '../purchasing.quantity';
import { purchaseOrderConfirmedEvent } from '../events/purchasing.events';
import { PurchaseOrderLine } from '../purchase-order-line/purchase-order-line.entity';
import { PurchaseOrderLineService } from '../purchase-order-line/purchase-order-line.service';
import { PurchaseOrder } from './purchase-order.entity';
import { MikroOrmPurchaseOrderRepository } from './repository/mikro-orm-purchase-order.repository';
import { TypeOrmPurchaseOrderRepository } from './repository/type-orm-purchase-order.repository';
import { PurchasingCrudService } from '../purchasing-crud.service';

/** The series key purchase-order numbers are allocated from. */
const PURCHASE_ORDER_NUMBER_KEY = 'PO';

/** The statuses a purchase order may still be edited in. */
const EDITABLE_STATUSES: PurchaseOrderStatus[] = [...PURCHASE_ORDER_EDITABLE_STATUSES];

/** The statuses an order may still be sent from. */
const SENDABLE_STATUSES: PurchaseOrderStatus[] = [PurchaseOrderStatus.DRAFT];

/** The statuses an order may still be cancelled from. A cancellation after a receipt is a closure. */
const CANCELABLE_STATUSES: PurchaseOrderStatus[] = [PurchaseOrderStatus.DRAFT, PurchaseOrderStatus.SENT];

/** The statuses goods may still be received against. */
const RECEIVABLE_STATUSES: PurchaseOrderStatus[] = [
	PurchaseOrderStatus.SENT,
	PurchaseOrderStatus.ACKNOWLEDGED,
	PurchaseOrderStatus.PARTIALLY_RECEIVED
];

/** The statuses an order may be closed from. */
const CLOSABLE_STATUSES: PurchaseOrderStatus[] = [
	PurchaseOrderStatus.PARTIALLY_RECEIVED,
	PurchaseOrderStatus.RECEIVED
];

/** One day, which is the unit a settlement term and a lead time are stated in. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many times a derived write re-reads the order and redoes its derivation before giving up.
 *
 * The status a receipt leaves and the totals the lines produce are restatements of what the order
 * already says, so a version conflict on one of them means another writer moved the row — not that
 * the derivation was wrong. Three attempts is enough for the contention two concurrent receipts
 * produce and small enough that a row being rewritten in a loop is reported rather than waited on.
 */
const DERIVED_WRITE_ATTEMPTS = 3;

/**
 * Purchase orders: the lifecycle, the approval step and the derivation of the money.
 *
 * The lifecycle is a state machine with a permission behind each edge, because the edges are not
 * equivalent decisions. Approving commits the organization to buying; sending tells the supplier it
 * has bought; acknowledging records what the supplier said back; receiving is what moves stock and is
 * therefore owned by the goods-receipt service rather than by this one. An illegal edge is refused
 * with a stable code and leaves the row exactly as it was.
 *
 * Two rules are worth stating because they are easy to get subtly wrong:
 *
 * - **`CANCELED` is reachable only from `DRAFT` and `SENT`.** Once goods have arrived, abandoning the
 *   remainder is a closure, not a cancellation, because the receipts that exist have to stay
 *   accounted for.
 * - **`receivedAt` is non-null exactly when the status is `RECEIVED` or `CLOSED`.** Every write that
 *   changes the status writes the timestamp with it, so the two can never disagree.
 *
 * Three facts about the order are **snapshots taken when it is placed**, and none of them is read back
 * from the supplier afterwards: the settlement schedule and the simple form it stood in
 * (`paymentTermId`, `paymentTermsDaysSnapshot`), the date those produce (`dueDate`), and each line's
 * expected date, which comes from the lead time the line's own term resolved. A supplier renegotiated
 * today changes future orders only — a dunning report reads the order, never the supplier row.
 *
 * The approval is recorded as a fact — `approvedAt`, `approvedByUserId` and, when the platform's
 * approval machinery is registered, `approvalId` — rather than as a status. A draft that is waiting
 * for a decision is still a draft, and a refused approval has to leave the order where it was.
 */
@Injectable()
export class PurchaseOrderService extends PurchasingCrudService<PurchaseOrder> {
	constructor(
		readonly typeOrmPurchaseOrderRepository: TypeOrmPurchaseOrderRepository,
		readonly mikroOrmPurchaseOrderRepository: MikroOrmPurchaseOrderRepository,
		private readonly lineService: PurchaseOrderLineService,
		private readonly sequenceService: SequenceService,
		@Optional()
		@Inject(PURCHASING_APPROVAL)
		private readonly approval?: IPurchaseApprovalPort,
		@Optional()
		private readonly outbox?: EventOutboxService
	) {
		super(typeOrmPurchaseOrderRepository, mikroOrmPurchaseOrderRepository);
	}

	/*
	|--------------------------------------------------------------------------
	| Writing
	|--------------------------------------------------------------------------
	*/

	/**
	 * Raises a purchase order against an existing supplier.
	 *
	 * The number comes from the `PO` series, the vendor has to be usable, and every amount on the
	 * document is derived from the lines rather than accepted from the caller — which is what makes
	 * the header formula hold on every order the tenant will ever look at.
	 *
	 * The supplier's own terms are snapshotted here: the settlement schedule it states, unless the caller
	 * names one, and the due date those produce. A line that states no price is priced from the standing
	 * agreement at the same moment, so what a line costs and when it is expected both come from the
	 * agreement as it stood when the order was raised.
	 *
	 * @param entity The order to raise, with its lines.
	 * @returns The created order, with its lines and its totals.
	 * @throws ConflictException when the supplier is archived or inactive.
	 * @throws ForbiddenException when the order or one of its lines points at a row of another tenant.
	 */
	public async create(entity: Partial<PurchaseOrder> & IPurchaseOrderInput): Promise<PurchaseOrder> {
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();
		const lines = entity.lines ?? [];

		if (!entity.vendorId) {
			throw new ConflictException('PURCHASE_ORDER_VENDOR_REQUIRED: a purchase order must name a supplier.');
		}

		if (!entity.warehouseId) {
			throw new ConflictException(
				'PURCHASE_ORDER_WAREHOUSE_REQUIRED: a purchase order must name the location its goods arrive at.'
			);
		}

		if (!entity.currency) {
			throw new ConflictException(
				'PURCHASE_ORDER_CURRENCY_REQUIRED: a purchase order must state the currency its amounts are in.'
			);
		}

		const vendor = await this.assertVendorUsable(entity.vendorId);

		await this.assertWarehouseInOrganization(entity.warehouseId);

		if (entity.buyerUserId) {
			await this.assertBuyerInTenant(entity.buyerUserId);
		}

		await this.assertReferencesNotForeign(entity);

		const currency = entity.currency as CurrencyCode;
		const totals = this.lineService.computeOrderTotals(lines as IPurchaseOrderLineInput[], currency, entity.shippingTotal);
		const raisedAt = new Date();
		const context = { vendorId: entity.vendorId, currency, date: raisedAt, tenantId, organizationId };
		// Priced before the number is taken and the header is written: a line that is refused must leave
		// neither a gap in the series nor an empty draft.
		const prices = await this.lineService.priceLines(lines as IPurchaseOrderLineInput[], context);
		const number = await this.allocateNumber(PURCHASE_ORDER_NUMBER_KEY, 'purchase orders');
		const settlement = this.resolveSettlement(entity, vendor);

		const purchaseOrder = await super.create({
			number,
			vendorId: entity.vendorId,
			warehouseId: entity.warehouseId,
			vendorReference: entity.vendorReference,
			buyerUserId: entity.buyerUserId ?? RequestContext.currentUserId(),
			status: PurchaseOrderStatus.DRAFT,
			currency,
			...totals,
			paymentTermId: settlement.paymentTermId,
			paymentTermsDaysSnapshot: settlement.paymentTermsDaysSnapshot,
			dueDate: this.dueDateFrom(raisedAt, settlement.paymentTermsDaysSnapshot),
			expectedAt: entity.expectedAt,
			version: 1,
			note: entity.note,
			metadata: entity.metadata,
			tenantId,
			organizationId
		} as any);

		const written = await this.lineService.replaceLines(
			purchaseOrder.id,
			lines as IPurchaseOrderLineInput[],
			{ ...context, tenantId: purchaseOrder.tenantId, organizationId: purchaseOrder.organizationId },
			prices
		);
		const withTotals = await this.lineService.writeLineTotals(written, currency);

		// The header totals are written as part of CONSTRUCTING the order, not as a transition: the row
		// was inserted by this request a moment ago, no caller has read it and no version has been
		// published for it, so there is nothing for a conditional write to be predicated against — and a
		// second increment here would hand a freshly created order back at version 2. The totals have to
		// be rewritten because the lines that were actually persisted may have been priced from the
		// standing agreement rather than from what the caller stated. Every LATER recomputation goes
		// through `recomputeTotals`, which is conditional and does move the version.
		await super.update(purchaseOrder.id, {
			...this.lineService.computeTotalsForLines(withTotals, currency, purchaseOrder.shippingTotal)
		} as any);

		return await this.findOneScoped(purchaseOrder.id);
	}

	/**
	 * Amends a draft purchase order, replacing its line set when one is supplied.
	 *
	 * The totals are recomputed even when only the freight charge changed, because the header is a
	 * function of the lines and the charge together: a partial recomputation is how a total goes stale.
	 *
	 * @param id The order to amend.
	 * @param entity The fields to change.
	 * @returns The amended order, with its lines.
	 * @throws ConflictException when the order has left `DRAFT`.
	 * @throws ForbiddenException when the order or one of its lines points at a row of another tenant.
	 */
	public async update(id: ID, entity: Partial<PurchaseOrder> & Partial<IPurchaseOrderInput>): Promise<PurchaseOrder> {
		const purchaseOrder = await this.findOneScoped(id);

		this.assertVersion(purchaseOrder, (entity as { version?: number }).version);
		this.assertStatus(purchaseOrder, EDITABLE_STATUSES, 'amended');

		if (entity.buyerUserId) {
			await this.assertBuyerInTenant(entity.buyerUserId);
		}

		await this.assertReferencesNotForeign(entity);

		const currency = (entity.currency ?? purchaseOrder.currency) as CurrencyCode;
		const changes: Record<string, unknown> = {};

		for (const field of [
			'vendorReference',
			'buyerUserId',
			'paymentTermId',
			'paymentTermsDaysSnapshot',
			'expectedAt',
			'note',
			'metadata'
		] as const) {
			if (entity[field] !== undefined) {
				changes[field] = entity[field];
			}
		}

		if (entity.currency !== undefined) {
			changes.currency = currency;
		}

		// A changed settlement form is a changed due date: the date is a function of the snapshot, and
		// leaving the old one behind would make the two disagree on every ageing report.
		if (entity.paymentTermsDaysSnapshot !== undefined) {
			changes.dueDate = this.dueDateFrom(new Date(), entity.paymentTermsDaysSnapshot);
		}

		const context = {
			vendorId: purchaseOrder.vendorId,
			currency,
			tenantId: purchaseOrder.tenantId,
			organizationId: purchaseOrder.organizationId
		};
		const supplied = entity.lines;
		const replacesLines = Array.isArray(supplied) && supplied.length > 0;
		let expectedVersion = (entity as { version?: number }).version;
		let lines = await this.lineService.findForOrder(id);

		if (replacesLines) {
			// A line set that is refused leaves the order, and its approval, as they were.
			const prices = await this.lineService.priceLines(supplied as IPurchaseOrderLineInput[], context);

			// The lines are committed before the header is. The approval goes first, so a request that stops between
			// the two cannot leave new lines standing under the approval of the old ones.
			if (purchaseOrder.approvedAt) {
				purchaseOrder.version = await this.commitTransition(
					purchaseOrder,
					this.withdrawnApproval(purchaseOrder),
					expectedVersion
				);
				expectedVersion = purchaseOrder.version;
			}

			lines = await this.restatedOnFailure(purchaseOrder, async () => {
				const written = await this.lineService.replaceLines(
					id,
					supplied as IPurchaseOrderLineInput[],
					context,
					prices
				);

				return await this.lineService.writeLineTotals(written, currency);
			});

			if (entity.expectedAt === undefined) {
				changes.expectedAt = this.earliestExpectedAt(lines);
			}
		}

		const totals = this.lineService.computeTotalsForLines(
			lines,
			currency,
			entity.shippingTotal !== undefined ? entity.shippingTotal : purchaseOrder.shippingTotal
		);

		const amendment = { ...changes, ...totals, ...this.withdrawnApproval(purchaseOrder) };
		const commit = () => this.commitTransition(purchaseOrder, amendment, expectedVersion);

		if (replacesLines) {
			await this.restatedOnFailure(purchaseOrder, commit);
		} else {
			await commit();
		}

		return await this.findOneDetailed(id);
	}

	/**
	 * Runs one write of an amendment that replaces the lines, and restates the order when it fails.
	 *
	 * The lines that were already replaced stay replaced, so the totals are rewritten from the lines that stand, and
	 * an approval given meanwhile is withdrawn with them: a decision has to be asked for on what the order now says.
	 *
	 * @param purchaseOrder The draft being amended.
	 * @param write The write.
	 * @returns What the write answered.
	 */
	private async restatedOnFailure<T>(purchaseOrder: PurchaseOrder, write: () => Promise<T>): Promise<T> {
		try {
			return await write();
		} catch (error) {
			await this.lineService.rewriteLineTotals(purchaseOrder.id, purchaseOrder.currency);
			await this.recomputeTotalsFor(purchaseOrder.id);

			throw error;
		}
	}

	/**
	 * Deletes a draft purchase order.
	 *
	 * Only a draft: an order the supplier has been told about is cancelled, and an order goods arrived
	 * against is closed, because both of those leave a document that explains what happened.
	 *
	 * @param id The order to delete.
	 * @returns The deletion result.
	 * @throws ConflictException when the order has left `DRAFT`.
	 */
	public async delete(id: ID): Promise<any> {
		const purchaseOrder = await this.findOneScoped(id);

		this.assertStatus(purchaseOrder, EDITABLE_STATUSES, 'deleted');

		return await super.delete(id);
	}

	/**
	 * Withdraws a draft purchase order, by the same rule as `delete` (review R2-11).
	 *
	 * `DELETE /purchase-orders/:id/soft` and `softDeletePurchaseOrder` reached the inherited withdrawal with no
	 * lifecycle check, so an order the supplier had been told about — or one goods had arrived against — vanished
	 * from every read (`findOneScoped` skips retired rows), and nothing could receive against it, cancel it or close
	 * it. Only a draft is withdrawn; a sent order is cancelled and a received one is closed, because both of those
	 * leave a document that explains what happened. The withdrawal is made under a claim on the draft
	 * (`whileDraft`), so a `send` racing it cannot leave a sent order withdrawn.
	 *
	 * Recovering an order is not guarded: a withdrawal moves no counter and no total, so putting an order back
	 * restores exactly the state it was withdrawn in — which is also how an order withdrawn before this guard
	 * existed is brought back.
	 *
	 * @param id The order to withdraw.
	 * @param rest The find and save options the base method takes; the withdrawal takes none.
	 * @returns The withdrawn order.
	 * @throws NotFoundException when the order is not the caller's.
	 * @throws ConflictException with `PURCHASE_ORDER_INVALID_STATE` when it has left `DRAFT`, or
	 * `PURCHASE_ORDER_VERSION_CONFLICT` when it moved on while it was being withdrawn.
	 */
	public async softRemove(id: ID, ...rest: any[]): Promise<PurchaseOrder> {
		await this.whileDraft(id, 'deleted', async (manager) => {
			await manager.softDelete(PurchaseOrder, { id, ...this.writeScope } as never);
		});

		return (await this.typeOrmPurchaseOrderRepository.findOne({
			where: { id, ...this.writeScope } as never,
			withDeleted: true
		})) as PurchaseOrder;
	}

	/**
	 * Withdraws one line of a draft order and rewrites the totals, as removing it does (review R2-11).
	 *
	 * This is the operation the line surface calls (`DELETE /purchase-order-lines/:id/soft`,
	 * `softDeletePurchaseOrderLine`), because the header is a function of the whole line set and a withdrawn line
	 * has to leave it exactly as a removed one does; the inherited withdrawal left the header counting the line, on
	 * an order of any status. The withdrawal, the lines' derived totals and the header's are one transaction under a
	 * claim on the draft, so the order moves one version step and a racing `send` is refused or wins outright.
	 *
	 * @param lineId The line to withdraw.
	 * @returns The withdrawn line.
	 * @throws NotFoundException when the line or its order is not the caller's.
	 * @throws ConflictException with `PURCHASE_ORDER_INVALID_STATE` when the order has left `DRAFT`, or
	 * `PURCHASE_ORDER_VERSION_CONFLICT` when it moved on meanwhile.
	 */
	public async softRemoveLine(lineId: ID): Promise<PurchaseOrderLine> {
		const line = await this.lineService.findScoped(lineId);

		await this.whileDraft(line.purchaseOrderId as ID, 'amended', async (manager, purchaseOrder) => {
			await manager.softDelete(PurchaseOrderLine, { id: lineId, ...this.writeScope } as never);

			return { ...(await this.totalsOn(manager, purchaseOrder)), ...this.withdrawnApproval(purchaseOrder) };
		});

		return (await this.typeOrmPurchaseOrderRepository.manager.findOne(PurchaseOrderLine, {
			where: { id: lineId, ...this.writeScope } as never,
			withDeleted: true
		})) as PurchaseOrderLine;
	}

	/**
	 * Puts a withdrawn line back into a draft order and rewrites the totals (review R2-11).
	 *
	 * Putting a line back into a sent order would change what the supplier was told and what the order is waiting
	 * for, so it is made under the same claim as the withdrawal. The line is read back after the totals are
	 * rewritten, so the answer carries the total the order now holds for it.
	 *
	 * @param lineId The line to restore.
	 * @returns The restored line.
	 * @throws NotFoundException when the line or its order is not the caller's.
	 * @throws ConflictException with `PURCHASE_ORDER_INVALID_STATE` when the order has left `DRAFT`, or
	 * `PURCHASE_ORDER_VERSION_CONFLICT` when it moved on meanwhile.
	 */
	public async softRecoverLine(lineId: ID): Promise<PurchaseOrderLine> {
		const line = (await this.typeOrmPurchaseOrderRepository.manager.findOne(PurchaseOrderLine, {
			where: { id: lineId, ...this.writeScope } as never,
			withDeleted: true
		})) as PurchaseOrderLine | null;

		if (!line) {
			throw new NotFoundException(`PURCHASE_ORDER_LINE_NOT_FOUND: purchase-order line '${lineId}' could not be found.`);
		}

		await this.whileDraft(line.purchaseOrderId as ID, 'amended', async (manager, purchaseOrder) => {
			await manager.restore(PurchaseOrderLine, { id: lineId, ...this.writeScope } as never);

			return { ...(await this.totalsOn(manager, purchaseOrder)), ...this.withdrawnApproval(purchaseOrder) };
		});

		return await this.lineService.findScoped(lineId);
	}

	/**
	 * Makes one change to a draft order under a claim on it.
	 *
	 * The order's version moves first, conditionally on the order still being `DRAFT` at the version this call read,
	 * in the same transaction as the change: the statement takes the order's row lock, so a `send` — or any other
	 * versioned transition — that read the same version either committed first, and the claim matches nothing, or
	 * finds the version moved when it writes, and is refused. A change that answers a patch (the totals) writes it in
	 * the same transaction, without a second version step.
	 *
	 * @param purchaseOrderId The order.
	 * @param action The act, named in the refusal.
	 * @param change The change, run on the transaction once the claim holds.
	 * @throws NotFoundException when the order is not the caller's.
	 * @throws ConflictException with `PURCHASE_ORDER_INVALID_STATE` or `PURCHASE_ORDER_VERSION_CONFLICT`.
	 */
	private async whileDraft(
		purchaseOrderId: ID,
		action: string,
		change: (manager: EntityManager, purchaseOrder: PurchaseOrder) => Promise<Record<string, unknown> | void>
	): Promise<void> {
		await this.typeOrmPurchaseOrderRepository.manager.transaction(async (manager: EntityManager) => {
			const purchaseOrder = (await manager.findOne(PurchaseOrder, {
				where: { id: purchaseOrderId, ...this.writeScope } as never
			})) as PurchaseOrder | null;

			if (!purchaseOrder) {
				throw new NotFoundException(`PURCHASE_ORDER_NOT_FOUND: purchase order '${purchaseOrderId}' could not be found.`);
			}

			this.assertStatus(purchaseOrder, EDITABLE_STATUSES, action);

			const read = purchaseOrder.version;
			const claimed = await manager.update(
				PurchaseOrder,
				{
					id: purchaseOrder.id,
					status: PurchaseOrderStatus.DRAFT,
					version: read === null || read === undefined ? IsNull() : read,
					...this.writeScope
				} as never,
				{ version: (read ?? 1) + 1 } as never
			);

			if (readAffectedRows(claimed) === 0) {
				throw new ConflictException(
					`PURCHASE_ORDER_VERSION_CONFLICT: purchase order '${purchaseOrder.number}' changed while it was being ${action}. Read it again.`
				);
			}

			const patch = await change(manager, purchaseOrder);

			if (patch && Object.keys(patch).length) {
				await manager.update(PurchaseOrder, { id: purchaseOrder.id, ...this.writeScope } as never, patch as never);
			}
		});
	}

	/**
	 * Rewrites the derived total of every live line of an order on a transaction, and answers the header totals they
	 * sum to — what `rewriteLineTotals` and `recomputeTotalsFor` do after a line is removed, on the change's own
	 * transaction.
	 *
	 * @param manager The open transaction.
	 * @param purchaseOrder The order, as the claim read it.
	 * @returns The header totals.
	 */
	private async totalsOn(manager: EntityManager, purchaseOrder: PurchaseOrder): Promise<Record<string, unknown>> {
		const lines = await this.linesOn(manager, purchaseOrder.id);

		for (const line of lines) {
			line.total = this.lineService.computeLineAmounts(
				{ quantity: line.quantity, unitCost: line.unitCost, taxRate: line.taxRate, discountTotal: line.discountTotal },
				purchaseOrder.currency
			).total;
			await manager.save(PurchaseOrderLine, line);
		}

		return { ...this.lineService.computeTotalsForLines(lines, purchaseOrder.currency, purchaseOrder.shippingTotal) };
	}

	/**
	 * @param manager The open transaction.
	 * @param purchaseOrderId The order.
	 * @returns Its live lines as the transaction sees them, oldest first.
	 */
	private async linesOn(manager: EntityManager, purchaseOrderId: ID): Promise<PurchaseOrderLine[]> {
		return (await manager.find(PurchaseOrderLine, {
			where: { purchaseOrderId, ...this.writeScope } as never,
			order: { createdAt: 'ASC' } as never
		})) as PurchaseOrderLine[];
	}

	/*
	|--------------------------------------------------------------------------
	| The lifecycle
	|--------------------------------------------------------------------------
	*/

	/**
	 * Approves a draft purchase order internally.
	 *
	 * When the platform's approval machinery is registered the approval is raised through it, so a
	 * threshold policy applies and the approver sees the request in their own list; the id it answers
	 * with is recorded on the order. Without it, the approval is recorded on the order alone — a
	 * tenant that approves by role does not need a second row to say so.
	 *
	 * @param id The order to approve.
	 * @param note An operator note kept on the order.
	 * @returns The approved order.
	 * @throws ConflictException when the order is not a draft.
	 */
	public async approve(id: ID, note?: string, expectedVersion?: number): Promise<PurchaseOrder> {
		const purchaseOrder = await this.findOneScoped(id);

		if (purchaseOrder.approvedAt) {
			return purchaseOrder;
		}

		this.assertVersion(purchaseOrder, expectedVersion);
		this.assertStatus(purchaseOrder, EDITABLE_STATUSES, 'approved');

		let approvalId: ID | undefined;

		if (this.approval) {
			const result = await this.approval.requestApproval({
				purchaseOrderId: purchaseOrder.id,
				name: `Purchase order ${purchaseOrder.number}`,
				amount: purchaseOrder.grandTotal,
				currency: purchaseOrder.currency,
				note
			});

			approvalId = result?.approvalId;
		}

		await this.commitTransition(
			purchaseOrder,
			{
				approvedAt: new Date(),
				approvedByUserId: RequestContext.currentUserId(),
				approvalId: approvalId ?? purchaseOrder.approvalId,
				note: note ?? purchaseOrder.note
			},
			expectedVersion
		);

		return await this.findOneScoped(id);
	}

	/**
	 * Sends a purchase order to the supplier.
	 *
	 * This is the transition the incoming figure turns on: from `SENT` onwards the ordered remainder
	 * is what the receiving location is waiting for, which is why it is the edge with its own
	 * permission and its own timestamp.
	 *
	 * An order that has not been approved is refused. The approval step is what makes the spend a
	 * decision rather than an accident, and a tenant that does not want the step grants both
	 * permissions to the same role.
	 *
	 * @param id The order to send.
	 * @param options The recipient override and an operator note.
	 * @returns The sent order.
	 * @throws ConflictException when the order is not a draft, or has not been approved.
	 */
	public async send(
		id: ID,
		options: { email?: string; note?: string; expectedVersion?: number } = {}
	): Promise<PurchaseOrder> {
		const purchaseOrder = await this.findOneScoped(id);

		this.assertVersion(purchaseOrder, options.expectedVersion);
		this.assertStatus(purchaseOrder, SENDABLE_STATUSES, 'sent');

		if (!purchaseOrder.approvedAt) {
			throw new ConflictException(
				`PURCHASE_ORDER_NOT_APPROVED: purchase order '${purchaseOrder.number}' has not been approved, so it cannot be sent to the supplier.`
			);
		}

		const sentAt = new Date();
		const metadata = { ...(purchaseOrder.metadata ?? {}) } as Record<string, unknown>;

		if (options.email) {
			metadata.sentTo = options.email;
		}

		// This is the instant a lead time and a settlement term are measured from, so both are anchored
		// here: `expectedAt = orderedAt + leadTimeDays` per line, and the due date from the settlement
		// form that was snapshotted when the order was raised. Neither re-reads a supplier row or a term:
		// the line carries its own lead time, and the order carries its own settlement snapshot.
		//
		// The lines are dated BEFORE the order is written and the anchors travel in the same statement as
		// the status, because a transition is one version step. Two writes would move the counter twice
		// for one operation — so a client that predicted the `ETag` of its own request from the version it
		// read would be wrong about its own request — and the second of them would have been an
		// unpredicated write sitting immediately after a conditional one, which is the hole the
		// conditional one exists to close.
		const lines = await this.lineService.applyLeadTimes(id, sentAt);
		const anchored: Record<string, unknown> = {};

		if (purchaseOrder.paymentTermsDaysSnapshot !== undefined && purchaseOrder.paymentTermsDaysSnapshot !== null) {
			anchored.dueDate = this.dueDateFrom(sentAt, purchaseOrder.paymentTermsDaysSnapshot);
		}

		if (!purchaseOrder.expectedAt) {
			anchored.expectedAt = this.earliestExpectedAt(lines);
		}

		await this.commitTransition(
			purchaseOrder,
			{
				status: PurchaseOrderStatus.SENT,
				orderedAt: sentAt,
				sentAt,
				note: options.note ?? purchaseOrder.note,
				metadata,
				...anchored
			},
			options.expectedVersion
		);

		return await this.findOneScoped(id);
	}

	/**
	 * Records the supplier's acknowledgement, which may revise the expected date.
	 *
	 * Quantities are deliberately not revisable here: a supplier that cannot deliver what was ordered
	 * is answered by receiving what does arrive and closing the order short, which leaves the
	 * difference visible instead of rewriting the commitment that was made.
	 *
	 * The confirmation and its `purchasing.purchase_order.confirmed` fact commit in one transaction, decided on the
	 * order read under its row lock: an append that fails leaves the order `SENT`, so the same request confirms it again.
	 *
	 * @param id The order being acknowledged.
	 * @param options The revised expected date and an operator note.
	 * @returns The acknowledged order.
	 * @throws ConflictException when the order is not `SENT`.
	 */
	public async acknowledge(
		id: ID,
		options: { expectedAt?: Date; note?: string; expectedVersion?: number } = {}
	): Promise<PurchaseOrder> {
		await this.typeOrmPurchaseOrderRepository.manager.transaction(async (manager: EntityManager) => {
			const purchaseOrder = await this.lockOrder(manager, id);

			this.assertVersion(purchaseOrder, options.expectedVersion);
			this.assertStatus(purchaseOrder, [PurchaseOrderStatus.SENT], 'acknowledged');

			const confirmation = {
				status: PurchaseOrderStatus.ACKNOWLEDGED,
				acknowledgedAt: new Date(),
				expectedAt: options.expectedAt ?? purchaseOrder.expectedAt,
				note: options.note ?? purchaseOrder.note
			};
			const version = await this.commitTransition(
				purchaseOrder,
				confirmation,
				options.expectedVersion,
				this.versionedWriterOn(manager)
			);

			await this.announceConfirmed(manager, Object.assign(purchaseOrder, confirmation, { version }));
		});

		return await this.findOneScoped(id);
	}

	/**
	 * Appends `purchasing.purchase_order.confirmed` to the platform outbox, with the order's lines and what each still
	 * waits for, on the confirmation's transaction.
	 *
	 * The lines are read while the transaction holds the order's row lock, which a delivery takes before it moves a
	 * line, so the fact states the order as confirmed and never a delivery posted after it.
	 *
	 * @param manager The confirmation's transaction.
	 * @param purchaseOrder The order as the confirmation left it.
	 */
	private async announceConfirmed(manager: EntityManager, purchaseOrder: PurchaseOrder): Promise<void> {
		if (!this.outbox) {
			return;
		}

		const lines = await this.linesOn(manager, purchaseOrder.id);
		const event = purchaseOrderConfirmedEvent(purchaseOrder, lines);

		await this.outbox.append(manager, event);
	}

	/**
	 * Cancels a purchase order before anything arrived.
	 *
	 * Terminal, and the transition that removes the ordered quantities from the receiving location's
	 * incoming figure. An order goods arrived against cannot be cancelled: it is closed instead, so
	 * the receipts that exist stay explained.
	 *
	 * @param id The order to cancel.
	 * @param reason Why it was cancelled.
	 * @returns The cancelled order.
	 * @throws ConflictException when the order is neither a draft nor sent.
	 */
	public async cancel(id: ID, reason?: string, expectedVersion?: number): Promise<PurchaseOrder> {
		const purchaseOrder = await this.findOneScoped(id);

		this.assertVersion(purchaseOrder, expectedVersion);
		this.assertStatus(purchaseOrder, CANCELABLE_STATUSES, 'cancelled');

		await this.commitTransition(
			purchaseOrder,
			{
				status: PurchaseOrderStatus.CANCELED,
				canceledAt: new Date(),
				receivedAt: null,
				note: reason ?? purchaseOrder.note
			},
			expectedVersion
		);

		return await this.findOneScoped(id);
	}

	/**
	 * Closes an order short of the ordered quantity.
	 *
	 * Closing is the deliberate end of an order that will not be completed: the unreceived remainder
	 * leaves the incoming figure, and the receipts that exist remain part of the record. A partially
	 * received order is closed when the supplier will not deliver the rest; a fully received one is
	 * closed when the paperwork is finished. The transition is idempotent, so closing an order that is
	 * already closed answers with the order rather than with an error.
	 *
	 * @param id The order to close.
	 * @param reason Why it was closed short.
	 * @returns The closed order.
	 * @throws ConflictException when the order cannot be closed from its status.
	 */
	public async close(id: ID, reason?: string, expectedVersion?: number): Promise<PurchaseOrder> {
		const purchaseOrder = await this.findOneScoped(id);

		if (purchaseOrder.status === PurchaseOrderStatus.CLOSED) {
			return purchaseOrder;
		}

		this.assertVersion(purchaseOrder, expectedVersion);
		this.assertStatus(purchaseOrder, CLOSABLE_STATUSES, 'closed');

		await this.commitTransition(
			purchaseOrder,
			{
				status: PurchaseOrderStatus.CLOSED,
				closedAt: new Date(),
				// `receivedAt` is non-null exactly when the status is `RECEIVED` or `CLOSED`, so an order
				// closed before anything arrived is stamped here rather than left inconsistent.
				receivedAt: purchaseOrder.receivedAt ?? new Date(),
				note: reason ?? purchaseOrder.note
			},
			expectedVersion
		);

		return await this.findOneScoped(id);
	}

	/*
	|--------------------------------------------------------------------------
	| Reading, and the receipt side of the lifecycle
	|--------------------------------------------------------------------------
	*/

	/**
	 * Reads an order with everything a detail view shows.
	 *
	 * @param id The order to read.
	 * @returns The order, its lines, its receipts and its supplier.
	 * @throws NotFoundException when it is not the caller's.
	 */
	public async findOneDetailed(id: ID): Promise<PurchaseOrder> {
		const purchaseOrder = await this.typeOrmPurchaseOrderRepository.findOne({
			where: {
				id,
				tenantId: RequestContext.currentTenantId(),
				organizationId: RequestContext.currentOrganizationId()
			},
			relations: { lines: true, receipts: true, vendor: true, warehouse: true }
		});

		if (!purchaseOrder) {
			throw new NotFoundException(`PURCHASE_ORDER_NOT_FOUND: purchase order '${id}' could not be found.`);
		}

		return purchaseOrder;
	}

	/**
	 * Reads an order and checks that goods may still be received against it.
	 *
	 * The three refusals are three different facts and are reported as such: an order that was never
	 * sent has nothing to receive against, one that is already complete has nothing left, and a
	 * cancelled one is not coming at all.
	 *
	 * @param id The order being received against.
	 * @param expectedVersion The version the caller read, when it stated one.
	 * @returns The order.
	 * @throws ConflictException when the order is not in a receivable status.
	 */
	public async assertReceivable(id: ID, expectedVersion?: number): Promise<PurchaseOrder> {
		const purchaseOrder = await this.findOneScoped(id);

		this.assertReceivableState(purchaseOrder, expectedVersion);

		return purchaseOrder;
	}

	/**
	 * Checks that goods may still be received against an order already read — the same predicate
	 * {@link assertReceivable} applies, for a caller that read the order under its row lock and has to
	 * decide on that read rather than on an earlier one.
	 *
	 * @param purchaseOrder The order as the caller read it.
	 * @param expectedVersion The version the caller read, when it stated one.
	 * @throws ConflictException when the order is not in a receivable status, or has moved past the
	 * version the caller stated.
	 */
	public assertReceivableState(purchaseOrder: PurchaseOrder, expectedVersion?: number): void {
		this.assertVersion(purchaseOrder, expectedVersion);

		if (purchaseOrder.status === PurchaseOrderStatus.DRAFT) {
			throw new ConflictException(
				`PURCHASE_ORDER_NOT_SENT: purchase order '${purchaseOrder.number}' has not been sent to the supplier yet.`
			);
		}

		if (
			purchaseOrder.status === PurchaseOrderStatus.RECEIVED ||
			purchaseOrder.status === PurchaseOrderStatus.CLOSED
		) {
			throw new ConflictException(
				`PURCHASE_ORDER_ALREADY_RECEIVED: purchase order '${purchaseOrder.number}' has already been received.`
			);
		}

		if (!RECEIVABLE_STATUSES.includes(purchaseOrder.status)) {
			throw new ConflictException(
				`PURCHASE_ORDER_INVALID_STATE: purchase order '${purchaseOrder.number}' cannot be received in status ${purchaseOrder.status}.`
			);
		}
	}

	/**
	 * Locks the orders a receiving operation moves, on the caller's transaction, in identifier order.
	 *
	 * **This is the point a receipt and a reversal serialise on.** Each one moves its orders' line
	 * counters and then derives each order's status from all of its lines, inside one transaction; two
	 * of them against one order that interleaved would each derive the status from lines the other had
	 * not committed yet, and two that locked the order and its lines in different orders could wait on
	 * each other for ever. Taking every order row first, always in the same order, makes the operations
	 * on one order run one after the other and leaves those on different orders free to run side by
	 * side. Postgres and MySQL take `FOR UPDATE`; SQLite's single writer is the lock there.
	 *
	 * @param manager The caller's open transaction.
	 * @param ids The orders the operation moves.
	 * @returns The orders, read under their locks, keyed by id.
	 * @throws NotFoundException when an order is not the caller's.
	 */
	public async lockForReceiving(manager: EntityManager, ids: ID[]): Promise<Map<ID, PurchaseOrder>> {
		const locked = new Map<ID, PurchaseOrder>();

		for (const id of [...new Set(ids.map((one) => String(one)))].sort()) {
			const purchaseOrder = await this.lockOrder(manager, id);

			locked.set(purchaseOrder.id, purchaseOrder);
		}

		return locked;
	}

	/**
	 * Reads one order of the caller's on a transaction and holds its row until the transaction ends.
	 *
	 * @param manager The open transaction.
	 * @param id The order.
	 * @returns The order, read under its lock.
	 * @throws NotFoundException when the order is not the caller's.
	 */
	private async lockOrder(manager: EntityManager, id: ID): Promise<PurchaseOrder> {
		const purchaseOrder = (await manager.findOne(PurchaseOrder, {
			where: { id, ...this.writeScope } as never,
			...(this.takesRowLocks(manager) ? { lock: { mode: 'pessimistic_write' as const } } : {})
		})) as PurchaseOrder | null;

		if (!purchaseOrder) {
			throw new NotFoundException(`PURCHASE_ORDER_NOT_FOUND: purchase order '${id}' could not be found.`);
		}

		return purchaseOrder;
	}

	/**
	 * Rewrites the order's status from what its lines now say has arrived.
	 *
	 * Called after every receipt and every reversal, because the status is derived from the lines
	 * rather than tracked beside them: an order whose last shortfall was received is `RECEIVED`, one
	 * with some of its quantity in is `PARTIALLY_RECEIVED`, and one whose receipts were all reversed
	 * falls back to what the supplier last confirmed.
	 *
	 * Inside a caller's transaction (`manager`) the status is derived from the lines as that transaction
	 * sees them, and written on it, so the status commits with the receipt or reversal that moved the
	 * counters or not at all; the caller has already locked the order ({@link lockForReceiving}), so the
	 * conditional write is measured against the version read under that lock.
	 *
	 * @param id The order to refresh.
	 * @param manager The caller's open transaction, when it holds one.
	 * @returns The refreshed order.
	 */
	public async refreshReceiptState(id: ID, manager?: EntityManager): Promise<PurchaseOrder> {
		if (manager) {
			return await this.refreshReceiptStateOn(manager, id);
		}

		return await this.commitDerived(id, async (purchaseOrder) => {
			if (
				purchaseOrder.status === PurchaseOrderStatus.CANCELED ||
				purchaseOrder.status === PurchaseOrderStatus.CLOSED
			) {
				return null;
			}

			const lines = await this.lineService.findForOrder(id);
			const status = this.statusFromLines(lines, purchaseOrder);

			// `receivedAt` is written with the status rather than beside it: the column is non-null exactly
			// when the status is `RECEIVED` or `CLOSED`, and when a delivery last arrived on a partially
			// received order that instant is the receipt's own `receivedAt`, not the order's.
			return {
				status,
				receivedAt: status === PurchaseOrderStatus.RECEIVED ? new Date() : null
			};
		});
	}

	/**
	 * {@link refreshReceiptState} on the caller's transaction.
	 *
	 * @param manager The caller's open transaction.
	 * @param id The order to refresh.
	 * @returns The refreshed order, as the transaction now holds it.
	 * @throws ConflictException with `PURCHASE_ORDER_VERSION_CONFLICT` when the order moved past the
	 * version the transaction read, which the caller's lock makes impossible on Postgres and MySQL.
	 */
	private async refreshReceiptStateOn(manager: EntityManager, id: ID): Promise<PurchaseOrder> {
		const purchaseOrder = (await manager.findOne(PurchaseOrder, {
			where: { id, ...this.writeScope } as never
		})) as PurchaseOrder | null;

		if (!purchaseOrder) {
			throw new NotFoundException(`PURCHASE_ORDER_NOT_FOUND: purchase order '${id}' could not be found.`);
		}

		if (purchaseOrder.status === PurchaseOrderStatus.CANCELED || purchaseOrder.status === PurchaseOrderStatus.CLOSED) {
			return purchaseOrder;
		}

		const lines = (await manager.find(PurchaseOrderLine, {
			where: { purchaseOrderId: id, ...this.writeScope } as never
		})) as PurchaseOrderLine[];
		const status = this.statusFromLines(lines, purchaseOrder);
		// The same patch the standalone refresh writes: see `refreshReceiptState`.
		const patch = { status, receivedAt: status === PurchaseOrderStatus.RECEIVED ? new Date() : null };
		const read = purchaseOrder.version ?? 1;

		try {
			const committed = await commitVersionedUpdate(this.versionedWriterOn(manager), {
				id,
				expectation: { wildcard: true, versions: [] },
				where: this.writeScope,
				patch,
				readVersion: async () => read
			});

			return Object.assign(purchaseOrder, patch, { version: committed.version });
		} catch (error) {
			throw this.asDomainConflict(error, id, read);
		}
	}

	/**
	 * The kernel's conditional write, said to the caller's transaction: the same surface
	 * {@link versionedWriter} hands `commitVersionedUpdate`, bound to `manager` so the statement, the
	 * conflict and the increment stay the kernel's while the transaction stays the caller's — the adapter
	 * the stock engine binds its level writes with.
	 *
	 * @param manager The caller's open transaction.
	 * @returns The storage surface `commitVersionedUpdate` writes through.
	 */
	private versionedWriterOn(manager: EntityManager): Parameters<typeof commitVersionedUpdate>[0] {
		const writer = {
			update: (criteria: Record<string, unknown>, patch: Record<string, unknown>) =>
				manager.update(PurchaseOrder, criteria as never, patch as never),
			findOneByIdString: (id: ID) => manager.findOne(PurchaseOrder, { where: { id } as never })
		};

		return writer as unknown as Parameters<typeof commitVersionedUpdate>[0];
	}

	/**
	 * @param manager An open transaction.
	 * @returns Whether the dialect behind it has row locks to take; SQLite's single writer is its lock.
	 */
	private takesRowLocks(manager: EntityManager): boolean {
		const type = manager.connection?.options?.type as string | undefined;

		return type === DatabaseTypeEnum.postgres || type === DatabaseTypeEnum.mysql;
	}

	/**
	 * Reads an order and checks that its line set may still be written.
	 *
	 * Exposed because the line surface is reachable on its own: a line written directly still has to
	 * obey the same rule as one written with its order, and the rule belongs to the order rather than
	 * to the line.
	 *
	 * @param id The order.
	 * @returns The order.
	 * @throws ConflictException when the order has left `DRAFT`.
	 */
	public async assertEditable(id: ID): Promise<PurchaseOrder> {
		const purchaseOrder = await this.findOneScoped(id);

		this.assertStatus(purchaseOrder, EDITABLE_STATUSES, 'amended');

		return purchaseOrder;
	}

	/**
	 * Opens a draft for a change of its lines, and withdraws the approval it was given as it stood.
	 *
	 * The approval goes before the lines change rather than with the totals after them, so a change that stops half
	 * way leaves a draft to approve again.
	 *
	 * @param id The order.
	 * @returns The order.
	 * @throws ConflictException when the order has left `DRAFT`, or moved on meanwhile.
	 */
	public async openForAmendment(id: ID): Promise<PurchaseOrder> {
		const purchaseOrder = await this.assertEditable(id);

		if (purchaseOrder.approvedAt) {
			await this.commitTransition(purchaseOrder, this.withdrawnApproval(purchaseOrder));
		}

		return purchaseOrder;
	}

	/**
	 * Rewrites an order's header totals from the lines it currently holds.
	 *
	 * Called after a line was written on its own, because the header is a function of the whole line
	 * set: a line changed through the line surface has to leave the header exactly as correct as one
	 * changed through the order.
	 *
	 * @param id The order to recompute.
	 * @returns The order, with its totals written.
	 */
	public async recomputeTotalsFor(id: ID): Promise<PurchaseOrder> {
		const purchaseOrder = await this.findOneScoped(id);
		const lines = await this.lineService.findForOrder(id);

		return await this.recomputeTotals(id, lines, purchaseOrder.currency);
	}

	/**
	 * Reads an order scoped to the caller's tenant and organization.
	 *
	 * @param id The order to read.
	 * @returns The order.
	 * @throws NotFoundException when it is not the caller's.
	 */
	public async findOneScoped(id: ID): Promise<PurchaseOrder> {
		const purchaseOrder = await this.typeOrmPurchaseOrderRepository.findOne({
			where: {
				id,
				tenantId: RequestContext.currentTenantId(),
				organizationId: RequestContext.currentOrganizationId()
			}
		});

		if (!purchaseOrder) {
			throw new NotFoundException(`PURCHASE_ORDER_NOT_FOUND: purchase order '${id}' could not be found.`);
		}

		return purchaseOrder;
	}

	/**
	 * @param lines The order's lines as they stand.
	 * @param purchaseOrder The order.
	 * @returns The status the lines describe.
	 */
	private statusFromLines(lines: PurchaseOrderLine[], purchaseOrder: PurchaseOrder): PurchaseOrderStatus {
		if (!lines.length) {
			return purchaseOrder.status;
		}

		const settled = (line: PurchaseOrderLine): DecimalString =>
			sumQuantity([line.receivedQuantity, line.damagedQuantity]);

		const anythingArrived = lines.some((line) => toQuantityUnits(settled(line)) > 0n);

		if (!anythingArrived) {
			// Everything that arrived has been reversed away: the order is back to what the supplier
			// last confirmed, which is what makes a reversal leave no trace on the status.
			return purchaseOrder.acknowledgedAt ? PurchaseOrderStatus.ACKNOWLEDGED : PurchaseOrderStatus.SENT;
		}

		const complete = lines.every((line) => isAtLeastQuantity(settled(line), line.quantity));

		return complete ? PurchaseOrderStatus.RECEIVED : PurchaseOrderStatus.PARTIALLY_RECEIVED;
	}

	/**
	 * Writes the header totals that follow from the lines.
	 *
	 * @param id The order to write.
	 * @param lines The lines it holds.
	 * @param currency The order's currency.
	 * @returns The order, with its totals written.
	 */
	private async recomputeTotals(
		id: ID,
		lines: PurchaseOrderLine[],
		currency: CurrencyCode
	): Promise<PurchaseOrder> {
		// The totals move the version like every other observable change. They used to be written with no
		// version member at all, so a recomputation changed the order's `grandTotal` without moving the
		// counter and a client still holding the older version passed `assertVersion` and filed an
		// approval carrying a total that was no longer the order's.
		// Its only caller is the line surface, after a line was added, changed or removed: an amendment, so the
		// approval the draft had is withdrawn with the totals it was given for.
		return await this.commitDerived(id, async (purchaseOrder) => ({
			...this.lineService.computeTotalsForLines(lines, currency, purchaseOrder.shippingTotal),
			...this.withdrawnApproval(purchaseOrder)
		}));
	}

	/**
	 * The patch that withdraws a draft's approval when it is amended.
	 *
	 * An approval is of the order as it stood. `send` checks only that `approvedAt` is set, so an approved draft
	 * that was then amended (a line added, a quantity or a cost raised, the currency changed) went to the supplier
	 * on an approval of a different order, and the approve permission stopped separating anyone from the spend.
	 * Every amendment of an approved draft withdraws its approval, and the order is approved again before it is sent.
	 *
	 * @param purchaseOrder The draft being amended, as read before the amendment.
	 * @returns The members that clear the approval, or nothing when the draft had none.
	 */
	private withdrawnApproval(purchaseOrder: PurchaseOrder): Record<string, unknown> {
		return purchaseOrder.approvedAt ? { approvedAt: null, approvedByUserId: null, approvalId: null } : {};
	}

	/**
	 * Refuses an order, or lines of it, that point at a row of another tenant, before anything is written.
	 *
	 * @param entity The order as the caller states it, with its lines.
	 * @throws ForbiddenException when a named row belongs to another tenant.
	 */
	private async assertReferencesNotForeign(entity: { lines?: IPurchaseOrderLineInput[] }): Promise<void> {
		const { manager } = this.typeOrmPurchaseOrderRepository;
		const tenantId = RequestContext.currentTenantId();

		await assertPlainReferencesNotForeign(manager, entity, PURCHASE_ORDER_REFERENCES, tenantId);
		await this.lineService.assertReferencesNotForeign(entity.lines ?? []);
	}

	/**
	 * Refuses a buyer who is not a user of the caller's tenant (security audit P0 #6c).
	 *
	 * `buyerUserId` is the order's routing key for every approval and follow-up, and it is a plain column: no relation
	 * declares it, so the platform's cross-tenant check (`TenantAwareCrudService`, SEC-D-03), which reads relation join
	 * columns, never saw it, and `POST` / `PUT /purchase-orders` and `createPurchaseOrder` / `updatePurchaseOrder` stored
	 * any user id as given — a user of another tenant included. Users are rows of a tenant, so the buyer is read by the
	 * caller's tenant, and one that is not there is answered as one that does not exist.
	 *
	 * @param buyerUserId The user the caller named.
	 * @throws NotFoundException with `PURCHASE_ORDER_BUYER_NOT_FOUND` when no user of that id is in the caller's tenant.
	 */
	private async assertBuyerInTenant(buyerUserId: ID): Promise<void> {
		const found = await this.typeOrmPurchaseOrderRepository.manager.count(User, {
			where: { id: buyerUserId, tenantId: RequestContext.currentTenantId() } as never
		});

		if (!found) {
			throw new NotFoundException(
				`PURCHASE_ORDER_BUYER_NOT_FOUND: user '${buyerUserId}' could not be found in this tenant.`
			);
		}
	}

	/**
	 * Reads the supplier, refuses an archived or inactive one, and answers with the row.
	 *
	 * The supplier master is the platform's own vendor table, which this plugin extends rather than
	 * duplicates, so the check reads that row directly instead of going through another service: the
	 * order has to name a supplier that exists in the caller's organization. The row is answered back
	 * because the same read is what snapshots the supplier's settlement terms.
	 *
	 * @param vendorId The supplier to check.
	 * @returns The supplier row.
	 * @throws NotFoundException when the supplier does not exist in this tenant and organization.
	 * @throws ConflictException when it is archived or inactive.
	 */
	private async assertVendorUsable(vendorId: ID): Promise<OrganizationVendor> {
		const vendor = await this.typeOrmPurchaseOrderRepository.manager.findOne(OrganizationVendor, {
			where: {
				id: vendorId,
				tenantId: RequestContext.currentTenantId(),
				organizationId: RequestContext.currentOrganizationId()
			}
		});

		if (!vendor) {
			throw new NotFoundException(
				`PURCHASE_ORDER_VENDOR_NOT_FOUND: supplier '${vendorId}' could not be found in this organization.`
			);
		}

		if (vendor.isArchived === true || vendor.isActive === false) {
			throw new ConflictException(`PURCHASE_ORDER_VENDOR_INACTIVE: vendor '${vendorId}' is not active.`);
		}

		return vendor;
	}

	/**
	 * Refuses a receiving location outside the caller's organization.
	 *
	 * The order's location is where its goods are received: every receipt against it is posted there
	 * (`GoodsReceiptService.resolveWarehouse` refuses any other), and the stock ledger checks only the tenant of the
	 * location it writes at. A location of another organization of the tenant was taken as stated, so an order raised
	 * in one organization received stock into another's warehouse. It is read in the caller's tenant and
	 * organization, as the supplier is.
	 *
	 * @param warehouseId The location the order names.
	 * @throws NotFoundException when the location is not one of the caller's organization.
	 */
	private async assertWarehouseInOrganization(warehouseId: ID): Promise<void> {
		const warehouse = await this.typeOrmPurchaseOrderRepository.manager.findOne(Warehouse, {
			where: {
				id: warehouseId,
				tenantId: RequestContext.currentTenantId(),
				organizationId: RequestContext.currentOrganizationId()
			}
		});

		if (!warehouse) {
			throw new NotFoundException(
				`PURCHASE_ORDER_WAREHOUSE_NOT_FOUND: location '${warehouseId}' could not be found in this organization.`
			);
		}
	}

	/**
	 * Snapshots the settlement schedule an order runs on.
	 *
	 * The caller may name the schedule itself; otherwise the supplier's own applies, which is what the
	 * vendor-level settlement columns are for — and it is a **default**, never the agreement, exactly as
	 * a vendor-level lead time is. Both members are snapshotted rather than referenced, so a later edit
	 * to the supplier cannot move the due date of an order that has already been placed.
	 *
	 * @param entity The order as the caller raised it.
	 * @param vendor The supplier row.
	 * @returns The schedule id and the simple form in days, both as they stood at order time.
	 */
	private resolveSettlement(
		entity: Partial<IPurchaseOrderInput>,
		vendor: Pick<OrganizationVendor, 'paymentTermId' | 'paymentTermsDays'>
	): { paymentTermId?: ID; paymentTermsDaysSnapshot?: number } {
		const paymentTermId = entity.paymentTermId ?? vendor.paymentTermId ?? undefined;
		const stated = entity.paymentTermsDaysSnapshot;
		const days =
			stated === undefined || stated === null
				? vendor.paymentTermsDays ?? undefined
				: Number(stated);

		return {
			paymentTermId,
			paymentTermsDaysSnapshot: days === undefined || Number.isNaN(Number(days)) ? undefined : Number(days)
		};
	}

	/**
	 * @param anchor The instant the settlement term is measured from.
	 * @param days The term, in days.
	 * @returns The date the order falls due, or undefined when no term is stated — an order with no
	 * agreed schedule has no due date rather than one due immediately.
	 */
	private dueDateFrom(anchor: Date, days?: number): Date | undefined {
		if (days === undefined || days === null || !Number.isFinite(Number(days))) {
			return undefined;
		}

		return new Date(anchor.getTime() + Number(days) * DAY_MS);
	}

	/**
	 * @param lines The order's lines.
	 * @returns The earliest date the lines expect goods, or undefined when none states one. This is what
	 * the header's expected date means: it is the minimum over the lines, never a separate commitment.
	 */
	private earliestExpectedAt(lines: PurchaseOrderLine[]): Date | undefined {
		const dates = lines
			.map((line) => line.expectedAt)
			.filter((date): date is Date => Boolean(date))
			.map((date) => new Date(date).getTime());

		return dates.length ? new Date(Math.min(...dates)) : undefined;
	}

	/**
	 * Allocates the next number from a platform numbering series.
	 *
	 * @param key The series key.
	 * @param document The document being numbered, named in the error.
	 * @returns The formatted number.
	 * @throws ConflictException when the organization has no series for the key, which is a
	 * configuration fault worth naming rather than a generic failure.
	 */
	private async allocateNumber(key: string, document: string): Promise<string> {
		try {
			const allocated = await this.sequenceService.allocate(key);

			return allocated.formatted;
		} catch (error) {
			/*
			 * Only the *absence* of a series is this message's to report, and the distinction is not
			 * cosmetic: catching everything answered "no series is configured" for any failure at all —
			 * a contention timeout, a database error, a claim that never settled — so a broken allocation
			 * was reported as a misconfiguration and the real cause was never seen. The series being
			 * missing is a `NotFoundException` from the allocator; anything else keeps its own identity.
			 */
			if (error instanceof NotFoundException) {
				throw new ConflictException(
					`PURCHASE_ORDER_SEQUENCE_MISSING: no numbering series is configured for ${document} (key "${key}"), so a number cannot be allocated.`
				);
			}

			throw error;
		}
	}

	/**
	 * The domain's statement of the increment: one transition, one step.
	 *
	 * The increment is no longer *applied* here. It is applied by `commitVersionedUpdate`'s `bumpVersion`
	 * inside the same statement that checks the precondition, because a version computed by the
	 * application and written by an unpredicated `UPDATE` is not a lock — it is a value two writers can
	 * compute identically and both store. This remains the rule both halves follow, so a reader of this
	 * service can see what the counter does without going to the kernel for it, and it is what a caller
	 * predicting the `ETag` of its own write would compute.
	 *
	 * @param purchaseOrder The order.
	 * @returns The next optimistic-lock value.
	 */
	private nextVersion(purchaseOrder: Pick<IPurchaseOrder, 'version'>): number {
		return (purchaseOrder.version ?? 1) + 1;
	}

	/**
	 * Refuses a transition when the caller acted on a version that has since moved.
	 *
	 * This is the *early* refusal, and on its own it was never enough: it compares a value already read
	 * into memory against the caller's, and the `UPDATE` that followed carried no predicate at all, so
	 * two operators who both read version 3 both passed here and both wrote version 4 — the second
	 * silently erasing the first's approval. The write itself is now conditional
	 * ({@link commitTransition}), and this stays because it produces the domain's own error before any
	 * side effect of the transition has been attempted: `approve` asks the approval machinery for a
	 * decision *before* it writes, and a caller whose version is plainly stale should not have caused
	 * an approval request to be filed.
	 *
	 * @param purchaseOrder The order.
	 * @param expectedVersion The version the caller read, when it stated one.
	 * @throws ConflictException when the two differ.
	 */
	private assertVersion(purchaseOrder: Pick<IPurchaseOrder, 'id' | 'version'>, expectedVersion?: number): void {
		if (expectedVersion === undefined || expectedVersion === null) {
			return;
		}

		if ((purchaseOrder.version ?? 1) !== expectedVersion) {
			throw new ConflictException(
				`PURCHASE_ORDER_VERSION_CONFLICT: purchase order '${purchaseOrder.id}' has moved on since version ${expectedVersion}.`
			);
		}
	}

	/**
	 * The scope a conditional write on an order is predicated on, beyond the row's own identity.
	 *
	 * `commitVersionedUpdate` documents its `where` as the place the tenant and organization scope
	 * belongs, and states it in the negative: a conditional statement that names only an identifier is
	 * one another tenant's identifier can satisfy. The base class merges the caller's tenant into every
	 * `UPDATE` it issues, so this is belt and braces rather than the only guard — but it is the guard
	 * that survives a call that assembles its criteria by hand, and it costs a predicate.
	 *
	 * @returns The conditions a write is scoped by, empty when there is no caller in context — a job, a
	 * seeder or a test has no tenant to be scoped by and must not be scoped by an absent one.
	 */
	private get writeScope(): Record<string, unknown> {
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();

		return {
			...(tenantId ? { tenantId } : {}),
			...(organizationId ? { organizationId } : {})
		};
	}

	/**
	 * The kernel's conditional write, said to the base repository rather than to this service.
	 *
	 * `commitVersionedUpdate` reaches storage through `service.update`, and this class *overrides*
	 * `update` with the domain's amend-a-draft operation — a different method with a different meaning,
	 * which would re-enter the lifecycle instead of issuing a statement. The adapter binds the helper to
	 * the base class's own `update` and `findOneByIdString`, which is the same surface the helper
	 * expects and the same one every other versioned writer on the platform hands it.
	 *
	 * @returns The storage surface `commitVersionedUpdate` writes through.
	 */
	private versionedWriter(): Parameters<typeof commitVersionedUpdate>[0] {
		const writer = {
			update: (criteria: Record<string, unknown>, patch: Record<string, unknown>) =>
				super.update(criteria as any, patch as any),
			findOneByIdString: (id: ID) => super.findOneByIdString(id)
		};

		return writer as unknown as Parameters<typeof commitVersionedUpdate>[0];
	}

	/**
	 * Writes a transition under the version the order was read at, or refuses.
	 *
	 * **The comparison and the write are one statement.** `UPDATE purchase_order SET … , version =
	 * :next WHERE id = :id AND version = :expected AND tenantId = … ` — so there is no window between
	 * deciding and acting. What this replaces was a read, an in-memory comparison and an unpredicated
	 * write: two operators who read the order at version 3 and both approved it both passed the
	 * comparison and both wrote version 4, so one approval, one approver and (with the approval port
	 * bound) one of the two filed `request_approval` rows were silently overwritten by the other.
	 *
	 * The version is never taken from the caller's payload: it is derived here and written by the same
	 * statement that checks it, so a body carrying a `version` member cannot move the row past the
	 * value the write was predicated on.
	 *
	 * @param purchaseOrder The order as it was read, which is the version the write is predicated on.
	 * @param patch The columns to write, without a version.
	 * @param expectedVersion The version the caller stated, when it stated one.
	 * @param writer Where the statement goes: the base repository, or a caller's open transaction.
	 * @returns The version the order now holds, for a second write in the same operation.
	 * @throws ConflictException with `PURCHASE_ORDER_VERSION_CONFLICT` when the row moved on, and with
	 * `PURCHASE_ORDER_NOT_FOUND` when it is gone.
	 */
	private async commitTransition(
		purchaseOrder: Pick<IPurchaseOrder, 'id' | 'version'>,
		patch: Record<string, unknown>,
		expectedVersion?: number,
		writer: Parameters<typeof commitVersionedUpdate>[0] = this.versionedWriter()
	): Promise<number> {
		const read = purchaseOrder.version ?? 1;

		try {
			const committed = await commitVersionedUpdate(writer, {
				id: purchaseOrder.id,
				// A caller that stated the version it read is measured against exactly that version; one
				// that stated none is measured against the version this request read, which the wildcard
				// reaches through `readVersion` without a second query.
				expectation:
					expectedVersion === undefined || expectedVersion === null
						? { wildcard: true, versions: [] }
						: { wildcard: false, versions: [expectedVersion] },
				where: this.writeScope,
				patch,
				readVersion: async () => read
			});

			return committed.version;
		} catch (error) {
			throw this.asDomainConflict(error, purchaseOrder.id, expectedVersion ?? read);
		}
	}

	/**
	 * Re-reads the order, rebuilds the patch from what it now says and writes it conditionally, a
	 * bounded number of times.
	 *
	 * The two derived writers — the receipt status and the header totals — are not caller transitions:
	 * they restate what the lines already say, and a conflict means another writer moved the order
	 * between the read and the statement, not that the derivation was wrong. Refusing the caller for
	 * that would fail a goods receipt that had already posted its movements, so the derivation is
	 * simply redone against the row as it now stands. Redoing it is safe because the patch is a pure
	 * function of the lines and the order.
	 *
	 * Both writers used to carry no `version` member at all, which is worse than either outcome: a
	 * receipt changed the order's status and a recomputation changed its `grandTotal` without moving
	 * the counter, so a client still holding the older version passed `assertVersion` and filed an
	 * approval carrying a total that was no longer the order's.
	 *
	 * @param id The order to rewrite.
	 * @param build Produces the columns to write from the order as it now stands.
	 * @returns The rewritten order.
	 * @throws ConflictException when the order kept moving under every attempt.
	 */
	private async commitDerived(
		id: ID,
		build: (purchaseOrder: PurchaseOrder) => Promise<Record<string, unknown> | null>
	): Promise<PurchaseOrder> {
		let lastError: unknown;

		for (let attempt = 0; attempt < DERIVED_WRITE_ATTEMPTS; attempt++) {
			const purchaseOrder = await this.findOneScoped(id);
			const patch = await build(purchaseOrder);

			if (!patch) {
				return purchaseOrder;
			}

			try {
				await this.commitTransition(purchaseOrder, patch);

				return await this.findOneScoped(id);
			} catch (error) {
				lastError = error;
			}
		}

		throw lastError;
	}

	/**
	 * Restates the kernel's conditional-write failure in this domain's own vocabulary.
	 *
	 * The kernel answers `409 ENTITY_VERSION_CONFLICT` and `404 RESOURCE_NOT_FOUND`; the purchasing
	 * surface has answered `PURCHASE_ORDER_VERSION_CONFLICT` and `PURCHASE_ORDER_NOT_FOUND` since
	 * before the conditional write existed, and a client that matches on those codes must keep working.
	 * Anything that is not one of the two keeps its own identity rather than being relabelled.
	 *
	 * @param error Whatever the write threw.
	 * @param id The order the write was for.
	 * @param expectedVersion The version the statement was predicated on.
	 * @returns The error to raise.
	 */
	private asDomainConflict(error: unknown, id: ID, expectedVersion: number): unknown {
		const code = (error as { code?: unknown })?.code ?? (error as { response?: { code?: unknown } })?.response?.code;

		if (code === ApiErrorCode.ENTITY_VERSION_CONFLICT) {
			return new ConflictException(
				`PURCHASE_ORDER_VERSION_CONFLICT: purchase order '${id}' has moved on since version ${expectedVersion}.`
			);
		}

		if (code === ApiErrorCode.RESOURCE_NOT_FOUND) {
			return new NotFoundException(`PURCHASE_ORDER_NOT_FOUND: purchase order '${id}' could not be found.`);
		}

		return error;
	}

	/**
	 * @param purchaseOrder The order the transition is attempted on.
	 * @param allowed The statuses it may be attempted from.
	 * @param action The action being attempted, named in the error.
	 * @throws ConflictException when the order is not in one of the allowed statuses.
	 */
	private assertStatus(purchaseOrder: PurchaseOrder, allowed: PurchaseOrderStatus[], action: string): void {
		if (!allowed.includes(purchaseOrder.status)) {
			throw new ConflictException(
				`PURCHASE_ORDER_INVALID_STATE: purchase order '${purchaseOrder.number}' cannot be ${action} in status ${purchaseOrder.status}.`
			);
		}
	}
}
