import { ExecutionContext, NotFoundException, Type } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { featureFlagsOf } from '@gauzy/common';
import { FEATURE_METADATA } from '@gauzy/constants';
import { FeatureEnum } from '@gauzy/contracts';
import { FEATURE_GRAPHQL, FeatureFlagGuard, FeatureService, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { isFeatureEnabledByDefault } from '@gauzy/core/src/lib/feature/feature-default-state';
import { CampaignBudgetUsageController } from './campaign-budget-usage/campaign-budget-usage.controller';
import { CampaignBudgetController } from './campaign-budget/campaign-budget.controller';
import { CampaignController } from './campaign/campaign.controller';
import { CouponController } from './coupon/coupon.controller';
import { GiftCardTransactionController } from './gift-card-transaction/gift-card-transaction.controller';
import { GiftCardController } from './gift-card/gift-card.controller';
import {
	CampaignBudgetResolver,
	CampaignBudgetUsageResolver,
	CampaignResolver,
	CouponResolver,
	GiftCardResolver,
	GiftCardTransactionResolver,
	PromotionActionResolver,
	PromotionResolver,
	PromotionUsageResolver
} from './graphql/resolvers';
import { PromotionActionController } from './promotion-action/promotion-action.controller';
import { PromotionUsageController } from './promotion-usage/promotion-usage.controller';
import { PromotionController } from './promotion/promotion.controller';
import { PromotionFeatures } from './promotion.features';

/**
 * `FEATURE_PROMOTION` gates every promotion, coupon and campaign route and root field, and `FEATURE_GIFT_CARDS`
 * every gift-card one. The guard and the decorator are the platform's own; the feature service answers for the
 * codes a case names. Which tenants keep the codes on is the pricing data steps' spec.
 */

/** The key the GraphQL module writes `Query`, `Mutation` or `Subscription` under on a root field's handler. */
const RESOLVER_TYPE_METADATA = 'graphql:resolver_type';

const PROMOTION_CONTROLLERS: Type<unknown>[] = [
	PromotionController,
	PromotionActionController,
	PromotionUsageController,
	CouponController,
	CampaignController,
	CampaignBudgetController,
	CampaignBudgetUsageController
];
const PROMOTION_RESOLVERS: Type<unknown>[] = [
	PromotionResolver,
	PromotionActionResolver,
	PromotionUsageResolver,
	CouponResolver,
	CampaignResolver,
	CampaignBudgetResolver,
	CampaignBudgetUsageResolver
];
const GIFT_CARD_CONTROLLERS: Type<unknown>[] = [GiftCardController, GiftCardTransactionController];
const GIFT_CARD_RESOLVERS: Type<unknown>[] = [GiftCardResolver, GiftCardTransactionResolver];

/** The methods of a class and its parents that carry the metadata key, by name. */
function handlersWith(target: Type<unknown>, metadataKey: string): string[] {
	const names = new Set<string>();
	for (let prototype = target.prototype; prototype && prototype !== Object.prototype;) {
		for (const name of Object.getOwnPropertyNames(prototype)) {
			const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value;
			const isHandler = typeof handler === 'function' && Reflect.getMetadata(metadataKey, handler) !== undefined;
			if (isHandler) {
				names.add(name);
			}
		}
		prototype = Object.getPrototypeOf(prototype);
	}
	return [...names];
}

function contextOf(target: Type<unknown>, handler: string, type: 'http' | 'graphql'): ExecutionContext {
	return {
		getHandler: () => target.prototype[handler],
		getClass: () => target,
		getType: () => type,
		getArgByIndex: () => ({ fieldName: handler }),
		switchToHttp: () => ({ getRequest: () => ({ method: 'GET', url: `/${handler}` }) })
	} as unknown as ExecutionContext;
}

/** The platform guard over an empty cache, answering on for exactly the codes named. */
function guardEnabling(...codes: FeatureEnum[]): FeatureFlagGuard {
	const entries = new Map<string, boolean>();
	const cache = {
		get: async (key: string) => entries.get(key),
		set: async (key: string, value: boolean) => {
			entries.set(key, value);
		}
	};
	const featureService = { isFeatureEnabled: async (flag: FeatureEnum) => codes.includes(flag) };
	return new FeatureFlagGuard(cache as never, new Reflector(), featureService as unknown as FeatureService);
}

/** `true` when the guard let the request through, else what it threw. */
async function outcome(guard: FeatureFlagGuard, context: ExecutionContext): Promise<unknown> {
	try {
		return await guard.canActivate(context);
	} catch (error) {
		return error;
	}
}

describe.each([
	['FEATURE_PROMOTION', PromotionFeatures.PROMOTION, PROMOTION_CONTROLLERS, PROMOTION_RESOLVERS, 'on'],
	['FEATURE_GIFT_CARDS', PromotionFeatures.GIFT_CARDS, GIFT_CARD_CONTROLLERS, GIFT_CARD_RESOLVERS, 'off']
] as const)('the %s gate', (code, flag, controllers, resolvers, stateOfNewTenant) => {
	it(`reads the code the promotion plugin contributes, ${stateOfNewTenant} for a new tenant`, () => {
		expect(String(flag)).toBe(code);
		expect(isFeatureEnabledByDefault(code)).toBe(stateOfNewTenant === 'on');
	});

	it.each(controllers)(`%p states ${code} alone, checked after the two permission guards`, (controller) => {
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, controller))).toEqual([flag]);
		expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
	});

	it.each(resolvers)(`%p states the GraphQL code and ${code}`, (resolver) => {
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, resolver))).toEqual([FEATURE_GRAPHQL, flag]);
	});

	it.each(controllers)(
		`%p answers 404 on every route while ${code} is off, and lets it through when on`,
		async (controller) => {
			const routes = handlersWith(controller, PATH_METADATA);
			const everyCodeOn = guardEnabling(
				FEATURE_GRAPHQL,
				PromotionFeatures.PROMOTION,
				PromotionFeatures.GIFT_CARDS
			);
			const everyOtherCode = [FEATURE_GRAPHQL, PromotionFeatures.PROMOTION, PromotionFeatures.GIFT_CARDS].filter(
				(other) => other !== flag
			);
			const off = guardEnabling(...everyOtherCode);

			expect(routes).toEqual(expect.arrayContaining(['create', 'update', 'delete', 'findAll']));
			for (const route of routes) {
				expect(await outcome(off, contextOf(controller, route, 'http'))).toBeInstanceOf(NotFoundException);
				expect(await outcome(guardEnabling(flag), contextOf(controller, route, 'http'))).toBe(true);
				expect(await outcome(everyCodeOn, contextOf(controller, route, 'http'))).toBe(true);
			}
		}
	);

	it.each(resolvers)(
		`%p refuses every root field while ${code} is off, and lets it through with GraphQL on`,
		async (resolver) => {
			const fields = handlersWith(resolver, RESOLVER_TYPE_METADATA);

			expect(fields.length).toBeGreaterThan(0);
			for (const field of fields) {
				expect(
					await outcome(guardEnabling(FEATURE_GRAPHQL), contextOf(resolver, field, 'graphql'))
				).toBeInstanceOf(NotFoundException);
				expect(await outcome(guardEnabling(FEATURE_GRAPHQL, flag), contextOf(resolver, field, 'graphql'))).toBe(
					true
				);
			}
		}
	);
});
