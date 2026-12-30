import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { DeepPartial, FindOptionsWhere, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID } from '@gauzy/contracts';
import {
	Money,
	RequestContext,
	addDecimalStrings,
	assertPlainReferencesNotForeign,
	compareDecimalStrings
} from '@gauzy/core';
import { Order } from '../order/order.entity';
import { TypeOrmOrderRepository } from '../order/repository/type-orm-order.repository';
import { OrderLine } from './order-line.entity';
import { TypeOrmOrderLineRepository } from './repository/type-orm-order-line.repository';
import { MikroOrmOrderLineRepository } from './repository/mikro-orm-order-line.repository';
import {
	IOrderLineEntitlementPolicy,
	IOrderLineEntitlementPolicyPort,
	IOrderPlacedLines,
	ORDER_LINE_ENTITLEMENT_POLICY,
	placedLinesOf
} from './order-line-entitlement';
import { OrderCrudService } from '../order-crud.service';
import { ORDER_LINE_REFERENCES } from '../order.references';

/** One refund as the payment side records it against a line. */
export interface IRecordLineRefundInput {
	/** The order line the money was paid back on. */
	orderLineId: ID;
	/** The quantity paid back. */
	quantity: number | string;
	/** The money paid back, in the order's currency, as a positive magnitude. */
	amount: number | string;
	/** The order's currency; checked against the order the line belongs to. */
	currency: string;
}

/**
 * the lines of an order: what was bought, at the price it was bought at.
 *
 * The quantity counters are caches of the fulfilment and return rows that cause them and are never
 * authored here. The two **refund** counters are written here, because they are the one register whose
 * evidence lives in another capability: the `refund_line` rows belong to the payment domain and this
 * package must not read them, so the payment side reports what it paid back and this service moves the
 * register in one guarded write — the same division the invoicing register uses, where the bridge
 * writes the link and the counter together.
 *
 * A refund is recorded in as many parts as it was paid in, which is what makes two partial refunds of
 * one line expressible: the register accumulates both, and the reconciliation re-derives it from the
 * totals the payment side reports.
 */
@Injectable()
export class OrderLineService extends OrderCrudService<OrderLine> {
	constructor(
		readonly typeOrmOrderLineRepository: TypeOrmOrderLineRepository,
		readonly mikroOrmOrderLineRepository: MikroOrmOrderLineRepository,
		private readonly typeOrmOrderRepository: TypeOrmOrderRepository,
		/**
		 * What right each line grants (Q7-W5). Optional and last: bound by the installation that hosts the
		 * entitlement package; unbound, an order announces no lines.
		 */
		@Optional()
		@Inject(ORDER_LINE_ENTITLEMENT_POLICY)
		private readonly entitlementPolicy?: IOrderLineEntitlementPolicyPort
	) {
		super(typeOrmOrderLineRepository, mikroOrmOrderLineRepository);
	}

	/**
	 * Creates a line, refusing one that names a product, variant, seller, tax class, location or subscription of another tenant.
	 *
	 * @param entity The row to create.
	 * @returns The created row.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	public async create(entity: DeepPartial<OrderLine>): Promise<OrderLine> {
		await this.assertReferences(entity);

		return super.create(entity);
	}

	/**
	 * Changes a line, refusing a change that names a product, variant, seller, tax class, location or subscription of another tenant.
	 *
	 * @param id The row, or the conditions that select the rows to change.
	 * @param partialEntity The fields to change.
	 * @returns The update result, as the base class answers it.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	public async update(
		id: ID | FindOptionsWhere<OrderLine>,
		partialEntity: QueryDeepPartialEntity<OrderLine>
	): Promise<OrderLine | UpdateResult> {
		await this.assertReferences(partialEntity);

		return super.update(id, partialEntity);
	}

	/** Holds the plain id columns of a row to the caller's tenant (`order.references.ts`). */
	private async assertReferences(payload: object): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmOrderLineRepository.manager,
			payload,
			ORDER_LINE_REFERENCES,
			RequestContext.currentTenantId()
		);
	}

	private readonly logger = new Logger(OrderLineService.name);

	/**
	 * The `lines` an order's `order.placed` event carries, with the right each line grants (Q7-W5).
	 *
	 * The policy is the variant's, else the product's — the entitlement package answers which, from the catalogue.
	 * A line's own `metadata.entitlement` is not asked about: line metadata is whatever the cart editor wrote, and
	 * checkout copies it onto the order line, so honouring it let a cart editor choose the right a purchase grants
	 * (Greptile on #10914).
	 *
	 * Asked before the placement is committed, and it writes nothing, so it never fails the placement or changes a
	 * draft that the placement then refuses: an unbound port, a capability that is off for the order's scope, or a
	 * port that throws all answer `undefined` and the order announces no lines — what every order did before. The
	 * record of what was granted is written once the placement has committed (`recordPlacedEntitlements`).
	 *
	 * @param order The order being placed.
	 * @param lines Its lines.
	 * @returns The projection, or undefined when the entitlement capability does not answer for the order.
	 */
	public async placedLinesFor(
		order: Pick<Order, 'id' | 'tenantId' | 'organizationId'>,
		lines: readonly OrderLine[]
	): Promise<IOrderPlacedLines | undefined> {
		if (!this.entitlementPolicy || lines.length === 0) {
			return undefined;
		}

		let policies: Record<string, IOrderLineEntitlementPolicy | null> | null;

		try {
			policies = await this.entitlementPolicy.policiesFor({
				tenantId: order.tenantId ?? null,
				organizationId: order.organizationId ?? null,
				lines: lines.map((line) => ({
					orderLineId: line.id,
					productId: line.productId ?? null,
					variantId: line.variantId ?? null,
					quantity: Number(line.quantity ?? 1)
				}))
			});
		} catch (error) {
			this.logger.warn(
				`ORDER_ENTITLEMENT_POLICY_UNAVAILABLE: order ${order.id} is placed without its lines: ${
					(error as Error)?.message ?? error
				}`
			);
			return undefined;
		}

		if (!policies) {
			return undefined;
		}

		return placedLinesOf(lines, policies);
	}

	/**
	 * Records on each line the right its placement granted (`metadata.entitlement`), once the placement committed.
	 *
	 * The snapshot keeps what was bought readable on the line when the catalogue changes later. It is written after
	 * the placing write rather than before it, so a placement refused on a stale version leaves the draft as it was
	 * (Greptile on #10914). A line that grants a right carries exactly the policy the event announced; a line that
	 * grants nothing loses a `metadata.entitlement` a cart editor wrote, so the record never shows a right that was
	 * not granted. Its other metadata is kept. A write that fails is logged: the event already carries the policy.
	 *
	 * @param order The placed order.
	 * @param lines Its lines, as read for the placement.
	 * @param placed What its `order.placed` event carried, or undefined when it announced no lines.
	 */
	public async recordPlacedEntitlements(
		order: Pick<Order, 'id'>,
		lines: readonly OrderLine[],
		placed: IOrderPlacedLines | undefined
	): Promise<void> {
		if (!placed) {
			return;
		}

		const granted = new Map(placed.lines.map((line) => [String(line.orderLineId), line.entitlement]));

		for (const line of lines) {
			const metadata = { ...((line.metadata as Record<string, unknown>) ?? {}) };
			const policy = granted.get(String(line.id));

			if (policy) {
				metadata['entitlement'] = policy;
			} else if (metadata['entitlement'] !== undefined) {
				delete metadata['entitlement'];
			} else {
				continue;
			}

			try {
				await this.update(line.id, { metadata } as any);
			} catch (error) {
				this.logger.warn(
					`ORDER_LINE_ENTITLEMENT_NOT_SNAPSHOTTED: line ${line.id} of order ${order.id}: ${
						(error as Error)?.message ?? error
					}`
				);
			}
		}
	}

	/**
	 * Records one refund against a line, in as many parts as it was paid in.
	 *
	 * The line is read inside the transaction, the new counters are computed from what it holds plus
	 * this refund, and the write is conditional on the counters the transaction read — so two refunds
	 * written concurrently cannot both claim to be the second one. Both totals are exact decimals: a
	 * refunded amount that drifted by a rounding error would disagree with the ledger that caused it.
	 *
	 * @param input The refund to record.
	 * @returns The line, as it now stands.
	 * @throws BadRequestException when the quantity or the amount is not a positive decimal, when the
	 * line has not invoiced enough to refund that much, or when the line moved under this write.
	 * @throws NotFoundException when the line or its order does not exist in the caller's tenant.
	 */
	public async recordRefund(input: IRecordLineRefundInput): Promise<OrderLine> {
		const quantity = this.readPositive(input.quantity, 'quantity');
		const amount = this.readPositive(input.amount, 'amount');
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();

		if (!input.orderLineId) {
			throw new BadRequestException('ORDER_LINE_REFUND_LINE_REQUIRED: a refund is recorded against one order line.');
		}

		return await this.typeOrmOrderLineRepository.manager.transaction(async (manager) => {
			const line = await manager.findOne(OrderLine, {
				where: { id: input.orderLineId, tenantId, organizationId }
			});

			if (!line) {
				throw new NotFoundException(`ORDER_LINE_NOT_FOUND: no order line exists with id ${input.orderLineId}.`);
			}

			const order = await this.typeOrmOrderRepository.findOne({
				where: { id: line.orderId, tenantId, organizationId } as FindOptionsWhere<Order>
			});

			if (!order) {
				throw new NotFoundException(`ORDER_NOT_FOUND: no order exists with id ${line.orderId}.`);
			}

			if (String(order.currency).toUpperCase() !== String(input.currency ?? '').toUpperCase()) {
				throw new BadRequestException(
					`ORDER_LINE_REFUND_CURRENCY_MISMATCH: the order is in ${order.currency} and the refund states ${input.currency}, ` +
						'so the two cannot be summed into one total.'
				);
			}

			const refundedQuantity = addDecimalStrings(`${line.refundedQuantity ?? 0}`, quantity);
			const invoiced = `${line.invoicedQuantity ?? 0}`;

			if (compareDecimalStrings(refundedQuantity, invoiced) > 0) {
				throw new BadRequestException(
					`ORDER_LINE_REFUND_EXCEEDS_INVOICED: the line has billed ${invoiced} and ${refundedQuantity} would be refunded, ` +
						'which gives back more than was charged.'
				);
			}

			// Both the running total and this refund are money, so the sum goes through the platform money
			// helper: a refunded amount that drifted by a rounding error would disagree with the ledger that
			// caused it. The line carries no currency of its own — its order does.
			const refundedAmount = Money.of(`${line.refundedAmount ?? 0}`, order.currency)
				.add(Money.of(amount, order.currency))
				.toStorageString();

			const written = await manager.update(
				OrderLine,
				{
					id: line.id,
					refundedQuantity: (line.refundedQuantity ?? 0) as any,
					refundedAmount: (line.refundedAmount ?? 0) as any
				},
				{ refundedQuantity: Number(refundedQuantity), refundedAmount: Number(refundedAmount) } as any
			);

			if (!written.affected) {
				throw new BadRequestException(
					'ORDER_LINE_REFUND_CONFLICT: the line was refunded by another write between this one reading it and writing it, ' +
						'so the counters were not overwritten. Read the line and record the refund again.'
				);
			}

			return (await manager.findOne(OrderLine, { where: { id: line.id } })) as OrderLine;
		});
	}

	/**
	 * Re-derives a line's refund counters from the totals the payment side reports.
	 *
	 * The reconciliation half of the register: the payment domain owns the `refund_line` rows and this
	 * package owns the cache of them, so the truth is reported here rather than read across a package
	 * boundary. Running it twice produces the same numbers, which is what makes it safe to call from a
	 * nightly job.
	 *
	 * @param orderLineId The line to re-derive.
	 * @param totals What the succeeded refunds of the line add up to, as exact decimals.
	 * @returns The line, with its refund counters re-derived.
	 * @throws NotFoundException when the line is not the caller's.
	 */
	public async recomputeRefundCounters(
		orderLineId: ID,
		totals: { refundedQuantity: number | string; refundedAmount: number | string }
	): Promise<OrderLine> {
		const line = await this.findOneByIdString(orderLineId);
		const quantity = this.readDecimal(totals?.refundedQuantity ?? 0, 'refundedQuantity');
		const amount = this.readDecimal(totals?.refundedAmount ?? 0, 'refundedAmount');

		await this.typeOrmOrderLineRepository.update(line.id, {
			refundedQuantity: Number(quantity),
			refundedAmount: Number(amount)
		} as DeepPartial<OrderLine> as any);

		return (await this.typeOrmOrderLineRepository.findOne({ where: { id: line.id } })) as OrderLine;
	}

	/**
	 * @param value A value from a caller.
	 * @param field The field name, used in the refusal.
	 * @returns The value as an exact decimal string.
	 * @throws BadRequestException when the value is not a positive decimal.
	 */
	private readPositive(value: number | string, field: string): string {
		const text = this.readDecimal(value, field);

		if (compareDecimalStrings(text, '0') <= 0) {
			throw new BadRequestException(
				`ORDER_LINE_REFUND_INVALID: a refund is recorded as a positive ${field}; the direction is the refund itself.`
			);
		}

		return text;
	}

	/**
	 * @param value A value from a caller.
	 * @param field The field name, used in the refusal.
	 * @returns The value as an exact decimal string.
	 * @throws BadRequestException when the value is not a decimal number.
	 */
	private readDecimal(value: number | string, field: string): string {
		const text = typeof value === 'number' ? String(value) : `${value ?? ''}`.trim();

		if (text === '' || !/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) {
			throw new BadRequestException(`ORDER_LINE_REFUND_INVALID: ${field} "${text}" is not a decimal number.`);
		}

		return text;
	}
}
