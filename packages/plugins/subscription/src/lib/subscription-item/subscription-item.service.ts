import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { CurrencyCode, DecimalString, ID } from '@gauzy/contracts';
import { assertPlainReferencesNotForeign, Money, RequestContext } from '@gauzy/core';
import {
	ISubscriptionCatalogPort,
	ISubscriptionItemInput,
	ISubscriptionPricingPort,
	SUBSCRIPTION_CATALOG,
	SUBSCRIPTION_PRICING
} from '../subscription.types';
import { normalizeDecimal, recurringAmount } from '../subscription.cycle';
import { normalizeQuantity, toQuantityUnits } from '../subscription.quantity';
import { SUBSCRIPTION_ITEM_REFERENCES } from '../subscription.references';
import { currentScope } from '../subscription.scope';
import { movedReadOnlyMembers, notWritable, writableOnly } from '../subscription.writable';
import { SubscriptionItem } from './subscription-item.entity';
import { MikroOrmSubscriptionItemRepository } from './repository/mikro-orm-subscription-item.repository';
import { TypeOrmSubscriptionItemRepository } from './repository/type-orm-subscription-item.repository';
import { SubscriptionCrudService } from '../subscription-crud.service';

/**
 * The members a correction of a recurring line may move: `PUT /subscription-items/:id` and
 * `updateSubscriptionItem` both "correct a recurring line's quantity or price" (R2-G15).
 */
export const SUBSCRIPTION_ITEM_WRITABLE_MEMBERS: readonly string[] = ['quantity', 'unitPrice', 'position', 'metadata'];

/**
 * The recurring line set: what each cycle bills.
 *
 * Three rules shape every write here.
 *
 * **One row per `(subscription, variant)`.** A second row for the same variant would make "how many
 * of this does the customer get" answerable two ways, so a change to a variant's line is an update
 * of that row and never an insert beside it.
 *
 * **A removed line is soft-deleted, never erased.** A cycle that ran last month billed a line set
 * that must still be reconstructible, and the row that was removed is part of that answer.
 *
 * **A price is resolved, not invented.** When a caller states a unit price it is snapshotted as
 * given; when it does not, the price comes from the pricing capability. With no pricing capability
 * registered and no stated price, the write is refused rather than priced at zero, because a
 * recurring line that costs nothing is indistinguishable from a free plan.
 */
@Injectable()
export class SubscriptionItemService extends SubscriptionCrudService<SubscriptionItem> {
	constructor(
		readonly typeOrmSubscriptionItemRepository: TypeOrmSubscriptionItemRepository,
		readonly mikroOrmSubscriptionItemRepository: MikroOrmSubscriptionItemRepository,
		@Optional()
		@Inject(SUBSCRIPTION_PRICING)
		private readonly pricing?: ISubscriptionPricingPort,
		@Optional()
		@Inject(SUBSCRIPTION_CATALOG)
		private readonly catalog?: ISubscriptionCatalogPort
	) {
		super(typeOrmSubscriptionItemRepository, mikroOrmSubscriptionItemRepository);
	}

	/**
	 * Writes a subscription's whole line set, preserving the rows it replaces.
	 *
	 * Used at creation and by the prorated change path. Lines whose variant is no longer in the set
	 * are soft-deleted rather than removed; lines that are still there are updated in place, so their
	 * identity — and therefore any reference a cycle made to them — survives.
	 *
	 * @param subscriptionId The subscription the lines belong to.
	 * @param items The line set as the caller stated it.
	 * @param currency The currency the prices are expressed in.
	 * @param customerId The customer, so a customer-specific price list is honoured.
	 * @param defaultVariantId The variant to add when the caller named no lines at all.
	 * @returns The written lines, in position order.
	 */
	public async replaceItems(
		subscriptionId: ID,
		items: ISubscriptionItemInput[],
		currency: CurrencyCode,
		customerId?: ID,
		defaultVariantId?: ID
	): Promise<SubscriptionItem[]> {
		const requested = await this.prepareItems(items, currency, customerId, defaultVariantId);
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();
		const existing = await this.findForSubscription(subscriptionId);
		const kept = new Set<ID>();

		const written: SubscriptionItem[] = [];

		for (const item of requested) {
			kept.add(item.variantId);

			const current = existing.find((row) => row.variantId === item.variantId);

			if (current) {
				await super.update(current.id, {
					quantity: item.quantity,
					unitPrice: item.unitPrice,
					position: item.position
				} as any);

				written.push(await this.findOneScoped(current.id));
				continue;
			}

			const created = await super.create({
				subscriptionId,
				variantId: item.variantId,
				quantity: item.quantity,
				unitPrice: item.unitPrice,
				position: item.position,
				metadata: item.metadata,
				tenantId,
				organizationId
			} as any);

			written.push(created);
		}

		for (const row of existing) {
			if (!kept.has(row.variantId)) {
				await super.softDelete(row.id);
			}
		}

		return written.sort((left, right) => (left.position ?? 0) - (right.position ?? 0));
	}

	/**
	 * Writes a resolved line set inside a caller's transaction, as `replaceItems` writes one.
	 *
	 * A line whose variant is already there is updated in place, a new variant is added, and a line whose variant is
	 * no longer in the set is soft-deleted. On the transaction's manager the lines commit with the write they belong
	 * to: a change scheduled for the next period moves the plan and its lines together, so a refused claim on the
	 * subscription leaves the lines another change wrote where that change put them.
	 *
	 * @param manager The transaction.
	 * @param subscriptionId The subscription the lines belong to.
	 * @param lines The line set, already resolved (`prepareItems`).
	 */
	public async writePreparedItems(
		manager: EntityManager,
		subscriptionId: ID,
		lines: Array<{
			variantId: ID;
			quantity: DecimalString;
			unitPrice: DecimalString;
			position: number;
			metadata?: Record<string, unknown>;
		}>
	): Promise<void> {
		const repository = manager.getRepository(SubscriptionItem);
		const existing = await repository.find({ where: { subscriptionId, ...currentScope() } as never });
		const kept = new Set<ID>();

		for (const line of lines) {
			kept.add(line.variantId);

			const current = existing.find((row) => row.variantId === line.variantId);

			if (current) {
				await repository.update(current.id, {
					quantity: line.quantity,
					unitPrice: line.unitPrice,
					position: line.position
				} as never);
				continue;
			}

			await repository.save(
				repository.create({
					subscriptionId,
					variantId: line.variantId,
					quantity: line.quantity,
					unitPrice: line.unitPrice,
					position: line.position,
					metadata: line.metadata,
					tenantId: RequestContext.currentTenantId(),
					organizationId: RequestContext.currentOrganizationId()
				} as never)
			);
		}

		for (const row of existing) {
			if (!kept.has(row.variantId)) {
				await repository.softDelete(row.id);
			}
		}
	}

	/**
	 * Writes new quantities on lines the subscription has, inside a caller's transaction, as `changeQuantity` writes
	 * one: only the quantity of only the lines named, so a correction made to another line, or to this one's price,
	 * stands.
	 *
	 * @param manager The transaction.
	 * @param subscriptionId The subscription the lines belong to.
	 * @param lines The lines whose quantity changes, with the new quantity.
	 * @throws NotFoundException when the subscription has no line for one of the variants.
	 */
	public async writeQuantities(
		manager: EntityManager,
		subscriptionId: ID,
		lines: Array<{ variantId: ID; quantity: DecimalString }>
	): Promise<void> {
		const repository = manager.getRepository(SubscriptionItem);

		for (const line of lines) {
			const current = await repository.findOne({
				where: { subscriptionId, variantId: line.variantId, ...currentScope() } as never
			});

			if (!current) {
				throw new NotFoundException(
					`SUBSCRIPTION_ITEM_NOT_FOUND: subscription ${subscriptionId} has no recurring line for variant ${line.variantId}.`
				);
			}

			await repository.update(current.id, {
				quantity: this.storeQuantity(normalizeDecimal(line.quantity, '1'))
			} as never);
		}
	}

	/**
	 * Resolves a line set without writing it.
	 *
	 * Separated from `replaceItems` so a caller that has to write the lines inside its own transaction
	 * — creating a subscription writes the agreement, its lines, its first cycle and its event
	 * together — can still have the prices resolved by the one service that knows how.
	 *
	 * @param items The line set as the caller stated it.
	 * @param currency The currency the prices are expressed in.
	 * @param customerId The customer, so a customer-specific price list is honoured.
	 * @param defaultVariantId The variant to use when the caller named no lines at all.
	 * @returns The resolved lines, in position order.
	 * @throws BadRequestException when the set is empty, names no variant, or names one variant twice.
	 * @throws ForbiddenException when a line delivers a variant of another tenant.
	 */
	public async prepareItems(
		items: ISubscriptionItemInput[],
		currency: CurrencyCode,
		customerId?: ID,
		defaultVariantId?: ID
	): Promise<
		Array<{ variantId: ID; quantity: DecimalString; unitPrice: DecimalString; position: number; metadata?: Record<string, unknown> }>
	> {
		const requested = items?.length ? items : defaultVariantId ? [{ variantId: defaultVariantId }] : [];

		if (!requested.length) {
			throw new BadRequestException(
				'SUBSCRIPTION_ITEMS_REQUIRED: a subscription must name at least one recurring line, or a plan whose catalogue target resolves to a variant.'
			);
		}

		// Read on the TypeORM manager, which maps the variants under either ORM.
		await assertPlainReferencesNotForeign(
			this.typeOrmSubscriptionItemRepository.manager,
			requested,
			SUBSCRIPTION_ITEM_REFERENCES,
			RequestContext.currentTenantId()
		);

		const prepared: Array<{
			variantId: ID;
			quantity: DecimalString;
			unitPrice: DecimalString;
			position: number;
			metadata?: Record<string, unknown>;
		}> = [];
		const seen = new Set<ID>();

		for (const [index, item] of requested.entries()) {
			if (!item?.variantId) {
				throw new BadRequestException('A subscription line must name the variant it delivers.');
			}

			if (seen.has(item.variantId)) {
				throw new BadRequestException(
					`SUBSCRIPTION_ITEM_DUPLICATED: variant ${item.variantId} appears twice in the line set; state its quantity once.`
				);
			}

			seen.add(item.variantId);

			prepared.push({
				variantId: item.variantId,
				quantity: this.storeQuantity(normalizeDecimal(item.quantity, '1')),
				unitPrice: await this.resolveUnitPrice(item.variantId, currency, item.unitPrice, customerId),
				position: Number.isFinite(Number(item.position)) ? Number(item.position) : index,
				metadata: item.metadata
			});
		}

		return prepared;
	}

	/**
	 * Adds or updates one line without touching the rest of the set.
	 *
	 * @param subscriptionId The subscription the line belongs to.
	 * @param item The line as the caller stated it.
	 * @param currency The currency the price is expressed in.
	 * @param customerId The customer, so a customer-specific price list is honoured.
	 * @returns The written line.
	 */
	public async addItem(
		subscriptionId: ID,
		item: ISubscriptionItemInput,
		currency: CurrencyCode,
		customerId?: ID
	): Promise<SubscriptionItem> {
		const written = await this.replaceItems(
			subscriptionId,
			[
				...(await this.findForSubscription(subscriptionId)).map((row) => ({
					variantId: row.variantId,
					quantity: row.quantity,
					unitPrice: row.unitPrice,
					position: row.position
				})),
				item
			],
			currency,
			customerId
		);

		return written.find((row) => row.variantId === item.variantId);
	}

	/**
	 * Changes the quantity of one line.
	 *
	 * @param subscriptionId The subscription the line belongs to.
	 * @param variantId The variant whose line is changing.
	 * @param quantity The new quantity, as an exact decimal.
	 * @param currency The subscription's currency, which is stated by every caller of this method. It
	 * is not what the quantity is measured against — a quantity is stored at the quantity column's own
	 * scale, never at the currency's minor unit — but it stays on the signature so the callers that
	 * resolve a subscription's currency first do not have to special-case this one write.
	 * @returns The updated line.
	 * @throws NotFoundException when the subscription has no line for that variant.
	 */
	public async changeQuantity(
		subscriptionId: ID,
		variantId: ID,
		quantity: DecimalString | number,
		currency: CurrencyCode
	): Promise<SubscriptionItem> {
		const existing = await this.findForSubscription(subscriptionId);
		const current = existing.find((row) => row.variantId === variantId);

		if (!current) {
			throw new NotFoundException(
				`SUBSCRIPTION_ITEM_NOT_FOUND: subscription ${subscriptionId} has no recurring line for variant ${variantId}.`
			);
		}

		await super.update(current.id, { quantity: this.storeQuantity(normalizeDecimal(quantity, '1')) } as any);

		return await this.findOneScoped(current.id);
	}

	/**
	 * Corrects a recurring line: its quantity, its unit price, its position, its metadata (R2-G15).
	 *
	 * `PUT /subscription-items/:id` and `updateSubscriptionItem` reach this method. The route's DTO also declares
	 * `subscriptionId`, `variantId` and the tenant/organization members, and the base class wrote them verbatim, so
	 * a correction could move a billed line to another subscription, swap the variant it delivers or carry it into
	 * another organization of the tenant — with no proration, and past the one-row-per-`(subscription, variant)`
	 * rule the add/remove path keeps. The GraphQL input never declared those members. A change of subscription
	 * or variant is a removal and an addition through the subscription's own item routes (`/subscriptions/:id/items`),
	 * which prorate. The DTO shape is kept: a member that restates the stored value (a client that echoes the
	 * record back) is accepted, and a member that would move is refused with
	 * `SUBSCRIPTION_ITEM_FIELD_NOT_WRITABLE`. The line is read inside the caller's tenant and organization first,
	 * so a line of another organization is not found rather than corrected.
	 *
	 * The internal writes of this class (`replaceItems`, `changeQuantity`) call the base class directly and are
	 * not affected.
	 *
	 * @param id The line.
	 * @param partialEntity The members to change.
	 * @returns The update result, as the base class answers it.
	 * @throws BadRequestException `SUBSCRIPTION_ITEM_FIELD_NOT_WRITABLE` when the write would move a member other
	 * than the quantity, the unit price, the position or the metadata.
	 * @throws NotFoundException when the line is not the caller's.
	 */
	public async update(id: any, partialEntity: any): Promise<any> {
		if (typeof id !== 'string') {
			throw notWritable(
				'SUBSCRIPTION_ITEM_FIELD_NOT_WRITABLE',
				'a recurring line is corrected one at a time, by its id.',
				{
					criteria: id
				}
			);
		}

		const item = await this.findOneScoped(id);
		const patch: Record<string, unknown> = { ...((partialEntity ?? {}) as Record<string, unknown>) };
		const moved: string[] = [];

		// The relation spellings of the scope are compared by the id they carry, because the stored row holds the id
		// column and not the related object: `organization: { id }` of the line's own organization is an echo.
		for (const [relation, column] of [
			['organization', 'organizationId'],
			['tenant', 'tenantId']
		] as const) {
			const related = patch[relation];

			if (related !== undefined && related !== null) {
				const relatedId = typeof related === 'object' ? (related as { id?: unknown }).id : related;

				if (String(relatedId ?? '') !== String((item as unknown as Record<string, unknown>)[column] ?? '')) {
					moved.push(relation);
				}
			}

			delete patch[relation];
		}

		// `sentTo` is a request member of the base DTO, not a column of the line.
		delete patch['sentTo'];

		moved.push(
			...movedReadOnlyMembers(
				item as unknown as Record<string, unknown>,
				patch,
				SUBSCRIPTION_ITEM_WRITABLE_MEMBERS
			)
		);

		if (moved.length > 0) {
			throw notWritable(
				'SUBSCRIPTION_ITEM_FIELD_NOT_WRITABLE',
				`${moved.join(', ')} of recurring line '${id}' ${moved.length === 1 ? 'is' : 'are'} not moved by a ` +
					`correction: a line changes subscription or variant by being removed and added through ` +
					`/subscriptions/:id/items, which prorates.`,
				{ subscriptionItemId: id, fields: moved, writable: SUBSCRIPTION_ITEM_WRITABLE_MEMBERS }
			);
		}

		const correction = writableOnly(patch, SUBSCRIPTION_ITEM_WRITABLE_MEMBERS);

		// A write that only restated the stored scope or line moves nothing, and an empty SET is not a statement.
		if (Object.keys(correction).length === 0) {
			return item;
		}

		return super.update(id, correction as any);
	}

	/**
	 * Removes one line, preserving the row as history.
	 *
	 * @param subscriptionId The subscription the line belongs to.
	 * @param variantId The variant whose line is being removed.
	 * @returns The removed line's id.
	 * @throws BadRequestException when it is the subscription's last line, because a subscription with
	 * no lines bills nothing and would look like a free plan.
	 */
	public async removeItem(subscriptionId: ID, variantId: ID): Promise<ID> {
		const existing = await this.findForSubscription(subscriptionId);
		const current = existing.find((row) => row.variantId === variantId);

		if (!current) {
			throw new NotFoundException(
				`SUBSCRIPTION_ITEM_NOT_FOUND: subscription ${subscriptionId} has no recurring line for variant ${variantId}.`
			);
		}

		if (existing.length <= 1) {
			throw new BadRequestException(
				'SUBSCRIPTION_LAST_ITEM: a subscription must keep at least one recurring line; pause or cancel it instead of emptying it.'
			);
		}

		await super.softDelete(current.id);

		return current.id;
	}

	/**
	 * @param subscriptionId The subscription to read the lines of.
	 * @returns Its live lines, in position order.
	 */
	public async findForSubscription(subscriptionId: ID): Promise<SubscriptionItem[]> {
		return await this.typeOrmSubscriptionItemRepository.find({
			where: {
				subscriptionId,
				...currentScope()
			},
			order: { position: 'ASC' }
		});
	}

	/**
	 * @param subscriptionId The subscription to total.
	 * @param currency The currency the lines are expressed in.
	 * @returns The exact recurring amount of the line set, before any plan discount.
	 */
	public async recurringAmountOf(subscriptionId: ID, currency: CurrencyCode): Promise<Money> {
		return recurringAmount(await this.findForSubscription(subscriptionId), currency);
	}

	/**
	 * Reads a line inside the caller's tenant and organization.
	 *
	 * @param id The line to read.
	 * @returns The line.
	 * @throws NotFoundException when it is not the caller's.
	 */
	public async findOneScoped(id: ID): Promise<SubscriptionItem> {
		const item = await this.typeOrmSubscriptionItemRepository.findOne({
			where: {
				id,
				...currentScope()
			}
		});

		if (!item) {
			throw new NotFoundException('The subscription item was not found.');
		}

		return item;
	}

	/**
	 * The variant a product-level plan bills, when the caller named no lines.
	 *
	 * @param plan The plan being subscribed to.
	 * @returns The variant, or undefined for a plan that delivers nothing the catalogue knows about.
	 */
	public async variantOfPlan(plan: { productId?: ID; variantId?: ID }): Promise<ID | undefined> {
		if (plan?.variantId) {
			return plan.variantId;
		}

		if (plan?.productId && this.catalog) {
			return (await this.catalog.defaultVariantOf(plan.productId)) ?? undefined;
		}

		return undefined;
	}

	/**
	 * Resolves the recurring unit price of a line.
	 *
	 * @param variantId The variant being priced.
	 * @param currency The currency the price must be expressed in.
	 * @param stated The price the caller stated, when it stated one.
	 * @param customerId The customer, so a customer-specific price list is honoured.
	 * @returns The unit price at the money layer's storage scale.
	 * @throws BadRequestException when no price was stated and the pricing capability is not registered
	 * or returned nothing.
	 */
	public async resolveUnitPrice(
		variantId: ID,
		currency: CurrencyCode,
		stated?: DecimalString | number,
		customerId?: ID
	): Promise<DecimalString> {
		if (stated !== undefined && stated !== null && String(stated) !== '') {
			return this.store(normalizeDecimal(stated, '0'), currency);
		}

		if (!this.pricing) {
			throw new BadRequestException(
				`SUBSCRIPTION_PRICING_UNAVAILABLE: no price was stated for variant ${variantId} and the pricing capability is not registered, so its recurring price cannot be resolved.`
			);
		}

		const resolved = await this.pricing.resolveRecurringPrice({ variantId, customerId, currency });

		if (!resolved?.unitPrice) {
			throw new BadRequestException(
				`SUBSCRIPTION_PRICE_NOT_FOUND: no recurring price was resolved for variant ${variantId} in ${currency}.`
			);
		}

		return this.store(normalizeDecimal(resolved.unitPrice, '0'), currency);
	}

	/**
	 * Stores a recurring quantity at the scale its own column declares.
	 *
	 * A quantity is a count of units, so the currency of the prices beside it has no say in how it is
	 * measured: it is kept at `numeric(20,6)`, which is what `subscription_item.quantity` is. Rounding
	 * it at the currency's minor unit instead would silently change what the customer is billed — half
	 * a unit in a currency with no minor unit would become one.
	 *
	 * @param value An exact decimal quantity.
	 * @returns The quantity at the quantity column's scale.
	 * @throws BadRequestException when the quantity is negative or is not an exact decimal.
	 */
	private storeQuantity(value: DecimalString): DecimalString {
		if (toQuantityUnits(value) < 0n) {
			throw new BadRequestException(
				'SUBSCRIPTION_AMOUNT_INVALID: a recurring quantity or price cannot be negative.'
			);
		}

		return normalizeQuantity(value);
	}

	/**
	 * @param value An exact decimal.
	 * @param currency The currency it is expressed in.
	 * @returns The value at the storage scale of a money column.
	 * @throws BadRequestException when the value is negative or is not an exact decimal.
	 */
	private store(value: DecimalString, currency: CurrencyCode): DecimalString {
		const money = Money.of(value, currency).round();

		if (money.isNegative()) {
			throw new BadRequestException(
				'SUBSCRIPTION_AMOUNT_INVALID: a recurring quantity or price cannot be negative.'
			);
		}

		return money.toStorageString();
	}
}
