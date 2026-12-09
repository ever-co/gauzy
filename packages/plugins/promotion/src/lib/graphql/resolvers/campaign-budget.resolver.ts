import { Args, Mutation, Parent, Query, ResolveField, Resolver, Subscription } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { DecimalString, ID, PermissionsEnum } from '@gauzy/contracts';
import {
	deliverPayloadAsIs,
	EventBus,
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	tenantScopedEventStream
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { PromotionPermission } from '../../promotion.permissions';
import { PromotionFeatures } from '../../promotion.features';
import { ICampaign, ICampaignBudget, ICampaignBudgetUsage } from '../../promotion.types';
import { PromotionBudgetExhaustedEvent } from '../../events';
import { CampaignService } from '../../campaign/campaign.service';
import { CampaignBudgetService } from '../../campaign-budget/campaign-budget.service';
import { CampaignBudgetUsageService } from '../../campaign-budget-usage/campaign-budget-usage.service';
import { toDecimal, toUserError, toWhere } from '../wire';
import {
	IPageInput,
	IPromotionBudgetExhaustedPayload,
	ISortInput,
	RecoverCampaignBudgetPayload,
	SoftDeleteCampaignBudgetPayload,
	cursorOffset,
	toConnection,
	toOrder,
	toWindow
} from '../types';

/**
 * The column each sortable field of a budget page names.
 */
const CAMPAIGN_BUDGET_SORT_COLUMNS: Readonly<Record<string, string>> = {
	TYPE: 'type',
	LIMIT: 'limit',
	USED: 'used',
	CREATED_AT: 'createdAt',
	UPDATED_AT: 'updatedAt'
};

/**
 * Campaign ceilings over GraphQL.
 *
 * A budget is reachable from its campaign as well as from this listing, because the two callers are
 * different: an operator maintaining one campaign reads it through `Campaign.budget`, while a
 * reconciliation walks the ceilings here, one page at a time.
 *
 * The consumption column is **not** writable on either surface. `used` is a cache of the usage ledger
 * — the checkout advances it through a single conditional statement and a reversal gives it back — so
 * a hand-written value would be overwritten by the next reconciliation, and re-opening a ceiling is
 * the campaign's own operation rather than an edit of this row.
 *
 * **The gate is the catalogue's.** `FeatureFlagGuard` is appended to the guard chain this resolver
 * already carried, and the code it reads is `FEATURE_GRAPHQL` — the commerce catalogue's entry for "the
 * GraphQL endpoint and its resolvers, under the same guards and permissions as REST". The code is
 * imported rather than restated because the value has to agree with the catalogue's `code` and nothing
 * checks one string against another: a literal that drifted names a code no catalogue row carries, which
 * the guard resolves as disabled, so every field here would answer `Cannot query field <name>` for every
 * caller with nothing red anywhere. One statement on the class puts every field behind it, and a tenant
 * that switched the capability off is answered the refusal a disabled capability's routes answer with a
 * 404.
 *
 * `FEATURE_PROMOTION` stands beside it, the code the REST routes of the same records are gated on, so GraphQL
 * never serves what REST refuses.
 */
@Resolver('CampaignBudget')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(PromotionFeatures.PROMOTION)
@Permissions(PromotionPermission.PROMOTIONS_VIEW as PermissionsEnum)
export class CampaignBudgetResolver {
	constructor(
		private readonly campaignBudgetService: CampaignBudgetService,
		private readonly campaignBudgetUsageService: CampaignBudgetUsageService,
		private readonly campaignService: CampaignService,
		private readonly eventBus: EventBus
	) {}

	/**
	 * Lists the campaign ceilings of the caller's organization.
	 *
	 * @param filter How the listing is narrowed.
	 * @param sort How the listing is ordered.
	 * @param page The cursor window, when the caller walks one.
	 * @param limit The page size, when the caller states one instead.
	 * @param offset The offset, when the caller states one instead.
	 * @returns One page of ceilings.
	 */
	@Permissions(PromotionPermission.PROMOTIONS_VIEW as PermissionsEnum)
	@Query('campaignBudgets')
	async campaignBudgets(
		@Args('filter') filter?: Record<string, unknown>,
		@Args('sort') sort?: ISortInput,
		@Args('page') page?: IPageInput,
		@Args('limit') limit?: number,
		@Args('offset') offset?: number,
		@Args('withDeleted', { type: () => Boolean, nullable: true }) withDeleted?: boolean
	) {
		const order = toOrder(sort, CAMPAIGN_BUDGET_SORT_COLUMNS);
		const result = await this.campaignBudgetService.findBudgets({
			where: toWhere(filter),
			...(order ? { order } : {}),
			...toWindow(page, limit, offset),
			...(withDeleted ? { withDeleted: true } : {})
		});

		return toConnection(result, cursorOffset(page, offset));
	}

	/**
	 * Retires a campaign's ceiling recoverably, keeping the spend recorded against it.
	 *
	 * The route it mirrors is `DELETE /campaign-budgets/:id/soft`, inherited from `CrudController` and
	 * overridden by the controller only to state the permission the base leaves unstated. A ceiling
	 * carries the consumption of everything admitted under it, so the hard delete the endpoint also
	 * serves throws away the figures a campaign is reconciled against — which is what the soft route
	 * exists to avoid.
	 *
	 * The permission is the route's own, `PROMOTIONS_DELETE`, and not the class-level view grant.
	 *
	 * @param id The ceiling to retire.
	 * @returns The payload, carrying the budget as the soft delete left it.
	 */
	@Permissions(PromotionPermission.PROMOTIONS_DELETE as PermissionsEnum)
	@Mutation('softDeleteCampaignBudget')
	async softDeleteCampaignBudget(@Args('id') id: ID): Promise<SoftDeleteCampaignBudgetPayload> {
		try {
			return { budget: await this.campaignBudgetService.softRemove(id), operation: null, userErrors: [] };
		} catch (error) {
			return { budget: null, operation: null, userErrors: [toUserError(error)] };
		}
	}

	/**
	 * Restores a ceiling that was retired recoverably.
	 *
	 * The route it mirrors is `PUT /campaign-budgets/:id/recover`, inherited from `CrudController` and
	 * overridden by the controller only to state the permission the base leaves unstated. A restored
	 * ceiling bounds the reservations of its campaign again, which is why the route states the
	 * destructive grant rather than the edit one.
	 *
	 * @param id The ceiling to restore.
	 * @returns The payload, carrying the restored budget.
	 */
	@Permissions(PromotionPermission.PROMOTIONS_DELETE as PermissionsEnum)
	@Mutation('recoverCampaignBudget')
	async recoverCampaignBudget(@Args('id') id: ID): Promise<RecoverCampaignBudgetPayload> {
		try {
			return { budget: await this.campaignBudgetService.softRecover(id), operation: null, userErrors: [] };
		} catch (error) {
			return { budget: null, operation: null, userErrors: [toUserError(error)] };
		}
	}

	/**
	 * Streams the campaigns whose budget reached its ceiling, optionally narrowed to one promotion or
	 * one budget.
	 *
	 * The event is raised by the evaluation path when a reservation is refused, which is the moment an
	 * operator can still act: a budget reported as spent at the end of the month cannot be topped up in
	 * time.
	 *
	 * 🛑 **Held to the subscriber's tenant.** The stream used to read the bus and narrow on the id argument
	 * alone, so a subscriber holding the view grant was handed every tenant's events. The kernel's
	 * tenant-scoped stream admits only an event of the subscriber's tenant (captured when the subscription
	 * opened, never read from the publisher's request the bus calls back in) and organization, and
	 * `deliverPayloadAsIs` hands graphql-js the event itself as the field's value.
	 *
	 * @param promotionId The promotion to narrow the stream to, when the caller wants one.
	 * @param budgetId The budget to narrow the stream to, when the caller wants one.
	 * @returns The stream.
	 */
	@Permissions(PromotionPermission.PROMOTIONS_VIEW as PermissionsEnum)
	@Subscription('promotionBudgetExhausted', { resolve: deliverPayloadAsIs })
	promotionBudgetExhausted(
		@Args('promotionId') promotionId?: ID,
		@Args('budgetId') budgetId?: ID
	): AsyncIterable<IPromotionBudgetExhaustedPayload> {
		return tenantScopedEventStream<PromotionBudgetExhaustedEvent, IPromotionBudgetExhaustedPayload>(
			this.eventBus.ofType(PromotionBudgetExhaustedEvent),
			{
				narrow: (event) =>
					(!promotionId || event.promotionId === promotionId) && (!budgetId || event.budgetId === budgetId),
				tenantOf: (event) => event.tenantId,
				organizationOf: (event) => event.organizationId
			}
		);
	}

	/**
	 * The campaign the ceiling belongs to.
	 *
	 * @param budget The budget being read.
	 * @returns The campaign, or null when it has since been removed.
	 */
	@ResolveField('campaign')
	async campaign(@Parent() budget: ICampaignBudget): Promise<ICampaign | null> {
		if (budget.campaign) {
			return budget.campaign;
		}

		try {
			return await this.campaignService.findCampaignOrFail(budget.campaignId);
		} catch (error) {
			return null;
		}
	}

	/**
	 * The per-value consumption of a ceiling that is split by attribute.
	 *
	 * @param budget The budget being read.
	 * @returns The consumption rows, one per value of the budget's attribute.
	 */
	@ResolveField('usages')
	async usages(@Parent() budget: ICampaignBudget): Promise<ICampaignBudgetUsage[]> {
		if (Array.isArray(budget.usages)) {
			return budget.usages;
		}

		return await this.campaignBudgetUsageService.findByBudget(budget.id);
	}

	/**
	 * The ceiling: money for the spend types, a count for the usage types.
	 *
	 * The column is `numeric(20,6)` and is read through the platform's numeric transformer, which hands
	 * over a number; the schema declares a `Decimal`, so the value is rendered as an exact decimal here
	 * rather than exposed as a float.
	 *
	 * @param budget The budget being read.
	 * @returns The ceiling.
	 */
	@ResolveField('limit')
	limit(@Parent() budget: ICampaignBudget): DecimalString {
		return toDecimal(budget.limit) ?? '0.000000';
	}

	/**
	 * The consumption so far, including reservations.
	 *
	 * @param budget The budget being read.
	 * @returns The consumption.
	 */
	@ResolveField('used')
	used(@Parent() budget: ICampaignBudget): DecimalString {
		return toDecimal(budget.used) ?? '0.000000';
	}
}
