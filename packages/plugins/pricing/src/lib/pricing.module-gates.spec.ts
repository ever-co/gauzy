import { BadRequestException, ExecutionContext, NotFoundException, Type } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { featureFlagsOf } from '@gauzy/common';
import { FEATURE_METADATA } from '@gauzy/constants';
import { FeatureEnum } from '@gauzy/contracts';
import {
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	FeatureService,
	Organization,
	PermissionGuard,
	RequestContext,
	TenantPermissionGuard
} from '@gauzy/core';
import { isFeatureEnabledByDefault } from '@gauzy/core/src/lib/feature/feature-default-state';
import { EnablePricingAndPromotionForTenantsUsingThem1791000023125 } from './database/migrations/1791000023125-EnablePricingAndPromotionForTenantsUsingThem';
import { PricingFeatureDatabase } from './database/testing/pricing-feature-database';
import { ExchangeRateController } from './exchange-rate/exchange-rate.controller';
import { ExchangeRateResolver } from './graphql/resolvers/exchange-rate.resolver';
import { PriceListResolver } from './graphql/resolvers/price-list.resolver';
import { PricePreferenceResolver } from './graphql/resolvers/price-preference.resolver';
import { ProductPriceResolver } from './graphql/resolvers/product-price.resolver';
import { PriceListController } from './price-list/price-list.controller';
import { PriceListService } from './price-list/price-list.service';
import { PricePreferenceController } from './price-preference/price-preference.controller';
import { ProductPriceController } from './product-price/product-price.controller';
import { ProductPriceService } from './product-price/product-price.service';
import { PricingAuthoringGate } from './pricing-authoring-gate';
import { PricingFeatures } from './pricing.features';

/**
 * `FEATURE_PRICING` gates every pricing route and root field, and a tenant that holds pricing data keeps them;
 * `FEATURE_PRICE_TIERS` and `FEATURE_MULTI_CURRENCY` are read by the price services when a price or a list is
 * written with a quantity bound or in another currency than the organization's.
 *
 * The guard, the decorator and the feature resolution are the platform's own; only the cache and the tables the
 * resolution reads are doubled.
 */

/** The key the GraphQL module writes `Query`, `Mutation` or `Subscription` under on a root field's handler. */
const RESOLVER_TYPE_METADATA = 'graphql:resolver_type';

const CONTROLLERS: Type<unknown>[] = [
	PriceListController,
	ProductPriceController,
	PricePreferenceController,
	ExchangeRateController
];
const RESOLVERS: Type<unknown>[] = [
	PriceListResolver,
	ProductPriceResolver,
	PricePreferenceResolver,
	ExchangeRateResolver
];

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

/** The platform guard over an empty cache, answering from the feature service it is given. */
function guardOver(featureService: Pick<FeatureService, 'isFeatureEnabled'>): FeatureFlagGuard {
	const entries = new Map<string, boolean>();
	const cache = {
		get: async (key: string) => entries.get(key),
		set: async (key: string, value: boolean) => {
			entries.set(key, value);
		}
	};
	return new FeatureFlagGuard(cache as never, new Reflector(), featureService as FeatureService);
}

function enabling(...codes: FeatureEnum[]): Pick<FeatureService, 'isFeatureEnabled'> {
	return { isFeatureEnabled: async (flag: FeatureEnum) => codes.includes(flag) };
}

/** `true` when the guard let the request through, else what it threw. */
async function outcome(guard: FeatureFlagGuard, context: ExecutionContext): Promise<unknown> {
	try {
		return await guard.canActivate(context);
	} catch (error) {
		return error;
	}
}

describe('the pricing module gate', () => {
	it('reads the code the pricing plugin contributes, on for a new tenant', () => {
		expect(String(PricingFeatures.PRICING)).toBe('FEATURE_PRICING');
		expect(isFeatureEnabledByDefault('FEATURE_PRICING')).toBe(true);
	});

	it.each(CONTROLLERS)('%p states FEATURE_PRICING, checked after the two permission guards', (controller) => {
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, controller))).toEqual([PricingFeatures.PRICING]);
		expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
	});

	it.each(RESOLVERS)('%p states the GraphQL code and FEATURE_PRICING', (resolver) => {
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, resolver))).toEqual([
			FEATURE_GRAPHQL,
			PricingFeatures.PRICING
		]);
	});

	it.each(CONTROLLERS)(
		'%p answers 404 on every route while FEATURE_PRICING is off, and lets it through when on',
		async (controller) => {
			const routes = handlersWith(controller, PATH_METADATA);
			const off = guardOver(enabling(FEATURE_GRAPHQL));
			const on = guardOver(enabling(PricingFeatures.PRICING));

			expect(routes).toEqual(expect.arrayContaining(['create', 'update', 'delete', 'findAll']));
			for (const route of routes) {
				expect(await outcome(off, contextOf(controller, route, 'http'))).toBeInstanceOf(NotFoundException);
				expect(await outcome(on, contextOf(controller, route, 'http'))).toBe(true);
			}
		}
	);

	it.each(RESOLVERS)(
		'%p refuses every root field while FEATURE_PRICING is off, and lets it through with both codes on',
		async (resolver) => {
			const fields = handlersWith(resolver, RESOLVER_TYPE_METADATA);
			const off = guardOver(enabling(FEATURE_GRAPHQL));
			const on = guardOver(enabling(FEATURE_GRAPHQL, PricingFeatures.PRICING));

			expect(fields.length).toBeGreaterThan(0);
			for (const field of fields) {
				expect(await outcome(off, contextOf(resolver, field, 'graphql'))).toBeInstanceOf(NotFoundException);
				expect(await outcome(on, contextOf(resolver, field, 'graphql'))).toBe(true);
			}
		}
	);
});

const PRICING_FEATURE = '00000000-0000-4000-8000-0000000f0001';
/** Acme holds a price and switched pricing off, tenant-wide and for its organization. */
const ACME = '00000000-0000-4000-8000-00000000a001';
const ACME_ORGANIZATION = '00000000-0000-4000-8000-00000000a011';
/** Maple holds nothing and switched pricing off. */
const MAPLE = '00000000-0000-4000-8000-00000000d001';
/** Willow holds nothing and has no toggle. */
const WILLOW = '00000000-0000-4000-8000-00000000e001';
/** Birch is created after the data step: onboarding gives it a toggle at the catalogue default. */
const BIRCH = '00000000-0000-4000-8000-00000000b001';

/** The platform's feature service, reading the catalogue and the toggles the way a TypeORM read returns them. */
function featureServiceOver(database: PricingFeatureDatabase): FeatureService {
	const catalogue = {
		findOneBy: async ({ code }: { code: string }) => {
			const rows = await database.run(`SELECT "id" FROM "feature" WHERE "code" = ? AND "deletedAt" IS NULL`, [
				code
			]);
			return rows[0] ?? null;
		}
	};
	const toggles = {
		find: async ({ where }: { where: { tenantId: string; featureId: string } }) =>
			(await database.toggles()).filter(
				(row) => row.tenantId === where.tenantId && row.featureId === where.featureId && row.deletedAt === null
			)
	};
	return new FeatureService(catalogue as never, {} as never, toggles as never, {} as never);
}

describe('the pricing routes of existing tenants once the gate applies', () => {
	let database: PricingFeatureDatabase;

	const priceListsAnswerFor = async (tenantId: string, organizationId: string | null): Promise<unknown> => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(tenantId);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(organizationId);
		return await outcome(
			guardOver(featureServiceOver(database)),
			contextOf(PriceListController, 'findAll', 'http')
		);
	};

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		database = await PricingFeatureDatabase.open('sqlite');
		for (const tenantId of [ACME, MAPLE, WILLOW]) {
			await database.addTenant(tenantId);
		}
		await database.addFeature(PRICING_FEATURE, 'FEATURE_PRICING');
		await database.addRow('product_price', {
			id: '00000000-0000-4000-8000-000000009001',
			tenantId: ACME,
			organizationId: ACME_ORGANIZATION,
			currency: 'USD'
		});
		await database.addToggle('00000000-0000-4000-8000-000000007001', ACME, PRICING_FEATURE, false);
		await database.addToggle('00000000-0000-4000-8000-000000007002', ACME, PRICING_FEATURE, false, {
			organizationId: ACME_ORGANIZATION
		});
		await database.addToggle('00000000-0000-4000-8000-000000007003', MAPLE, PRICING_FEATURE, false);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await database?.close();
	});

	it('would refuse a tenant holding prices to the gate alone', async () => {
		expect(await priceListsAnswerFor(ACME, ACME_ORGANIZATION)).toBeInstanceOf(NotFoundException);
		expect(await priceListsAnswerFor(WILLOW, null)).toBeInstanceOf(NotFoundException);
	});

	it('keeps every route of a tenant holding prices, and of a tenant that had no toggle, once the data step ran', async () => {
		await database.migrate(new EnablePricingAndPromotionForTenantsUsingThem1791000023125(), 'up');

		expect(await priceListsAnswerFor(ACME, ACME_ORGANIZATION)).toBe(true);
		expect(await priceListsAnswerFor(ACME, null)).toBe(true);
		expect(await priceListsAnswerFor(WILLOW, null)).toBe(true);
	});

	it('refuses a tenant without data that switched pricing off', async () => {
		await database.migrate(new EnablePricingAndPromotionForTenantsUsingThem1791000023125(), 'up');

		expect(await priceListsAnswerFor(MAPLE, null)).toBeInstanceOf(NotFoundException);
	});

	it('opens the routes to a tenant created afterwards, whose toggle starts at the catalogue default', async () => {
		await database.migrate(new EnablePricingAndPromotionForTenantsUsingThem1791000023125(), 'up');
		await database.addTenant(BIRCH);
		await database.addToggle(
			'00000000-0000-4000-8000-000000007004',
			BIRCH,
			PRICING_FEATURE,
			isFeatureEnabledByDefault('FEATURE_PRICING')
		);

		expect(await priceListsAnswerFor(BIRCH, null)).toBe(true);
	});
});

const VARIANT = '00000000-0000-4000-8000-00000000a021';
/** A sibling organization of Acme's tenant that sells in euros. */
const EURO_ORGANIZATION = '00000000-0000-4000-8000-00000000a012';
const EURO_LIST = '00000000-0000-4000-8000-00000000a031';
const EURO_PRICE = '00000000-0000-4000-8000-00000000a041';
const ACME_TIER_PRICE = '00000000-0000-4000-8000-00000000a042';
const CURRENCY_OF: Record<string, string> = { [ACME_ORGANIZATION]: 'USD', [EURO_ORGANIZATION]: 'EUR' };

/** The rows stored before a case: a list and a price of the euro organization, and a quantity tier of Acme. */
const STORED_ROWS = [
	{
		id: EURO_LIST,
		tenantId: ACME,
		organizationId: EURO_ORGANIZATION,
		name: 'Retail EU',
		code: 'RETAIL-EU',
		currency: 'EUR'
	},
	{
		id: EURO_PRICE,
		tenantId: ACME,
		organizationId: EURO_ORGANIZATION,
		variantId: VARIANT,
		currency: 'EUR',
		amount: '11.000000',
		computeMode: 'AMOUNT',
		status: 'ACTIVE'
	},
	{
		id: ACME_TIER_PRICE,
		tenantId: ACME,
		organizationId: ACME_ORGANIZATION,
		variantId: VARIANT,
		currency: 'USD',
		amount: '9.000000',
		computeMode: 'AMOUNT',
		status: 'ACTIVE',
		minQuantity: '10'
	}
];

/** The id an update names, whether it is passed alone or inside a criteria object. */
function updatedId(criteria: unknown): unknown {
	if (criteria && typeof criteria === 'object') {
		return (criteria as { id?: unknown }).id;
	}
	return criteria;
}

/** Repository doubles holding the stored rows and the two organizations, with every write recorded. */
function repositoryOver(written: unknown[]) {
	const byId = async (options?: { where?: { id?: string } }) =>
		STORED_ROWS.find((row) => row.id === options?.where?.id) ?? null;
	return {
		find: async () => [],
		findOne: byId,
		findOneBy: async () => null,
		create: (partial: object) => ({ ...partial }),
		save: async (entity: object) => {
			written.push(entity);
			return entity;
		},
		update: async (criteria: unknown, changes: object) => {
			written.push({ id: updatedId(criteria), ...changes });
			return { affected: 1 };
		},
		manager: {
			findOne: async (entity: unknown, options: { where: { id: string } }) => {
				if (entity !== Organization) {
					return null;
				}
				return { id: options.where.id, currency: CURRENCY_OF[options.where.id] };
			}
		}
	};
}

/** The two price services with the authoring gate the module injects, over a feature service enabling the codes. */
function servicesEnabling(...codes: FeatureEnum[]) {
	return servicesEnablingPerOrganization({ [ACME_ORGANIZATION]: codes, [EURO_ORGANIZATION]: codes });
}

/** The same, with the codes each organization switched on. */
function servicesEnablingPerOrganization(enabled: Record<string, FeatureEnum[]>) {
	const written: unknown[] = [];
	const featureService = {
		// The request's own scope, as the platform's service answers it.
		isFeatureEnabled: jest.fn(async (flag: FeatureEnum) =>
			(enabled[String(RequestContext.currentOrganizationId())] ?? []).includes(flag)
		),
		isFeatureEnabledIn: jest.fn(async (flag: FeatureEnum, scope: { organizationId: string | null }) =>
			(enabled[String(scope.organizationId)] ?? []).includes(flag)
		)
	};
	const gate = new PricingAuthoringGate(featureService as unknown as FeatureService);
	const repository = repositoryOver(written);
	const prices = new ProductPriceService(
		repository as never,
		{} as never,
		{ resolveTaxInclusivity: async () => null } as never,
		{} as never,
		gate
	);
	const lists = new PriceListService(repository as never, {} as never, prices, gate);
	return { prices, lists, written, featureService };
}

/** What a write did: the row it stored, or the refusal. */
async function writeOutcome(write: () => Promise<unknown>): Promise<unknown> {
	try {
		return await write();
	} catch (error) {
		return error;
	}
}

describe('the tier and currency checks of the price services', () => {
	const price = { variantId: VARIANT, currency: 'USD', amount: '12.000000' };

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(ACME);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ACME_ORGANIZATION);
	});

	afterEach(() => jest.restoreAllMocks());

	it('refuses a price with a quantity bound with a 400 naming FEATURE_PRICE_TIERS while it is off', async () => {
		const { prices, written } = servicesEnabling();

		const refused = await writeOutcome(() => prices.createOne({ ...price, minQuantity: '10' }));

		expect(refused).toBeInstanceOf(BadRequestException);
		expect((refused as Error).message).toContain('FEATURE_PRICE_TIERS');
		expect(written).toEqual([]);
	});

	it('writes the tier once FEATURE_PRICE_TIERS is on', async () => {
		const { prices, written } = servicesEnabling(PricingFeatures.PRICE_TIERS);

		await prices.createOne({ ...price, minQuantity: '10', maxQuantity: '49' });

		expect(written).toHaveLength(1);
	});

	it('refuses a price in another currency than the organization with a 400 naming FEATURE_MULTI_CURRENCY', async () => {
		const { prices, written } = servicesEnabling(PricingFeatures.PRICE_TIERS);

		const refused = await writeOutcome(() => prices.createOne({ ...price, currency: 'EUR' }));

		expect(refused).toBeInstanceOf(BadRequestException);
		expect((refused as Error).message).toContain('FEATURE_MULTI_CURRENCY');
		expect(written).toEqual([]);
	});

	it('writes a price in the organization currency, whatever its case, with both codes off', async () => {
		const { prices, written, featureService } = servicesEnabling();

		await prices.createOne({ ...price, currency: 'usd' });

		expect(written).toHaveLength(1);
		expect(featureService.isFeatureEnabledIn).not.toHaveBeenCalled();
	});

	it('refuses a whole atomic batch before writing anything when one row is a tier and the code is off', async () => {
		const { prices, written } = servicesEnabling();

		const refused = await writeOutcome(() =>
			prices.bulkUpsert({ atomic: true, items: [price, { ...price, minQuantity: '10' }] as never })
		);

		expect((refused as Error).message).toMatch(/PRICE_BULK_INVALID: row 1 .*FEATURE_PRICE_TIERS/);
		expect(written).toEqual([]);
	});

	it('reports a refused tier row of a plain batch and still writes the others', async () => {
		const { prices, written } = servicesEnabling();

		const result = await prices.bulkUpsert({ items: [price, { ...price, maxQuantity: '9' }] as never });

		expect(result.succeeded).toHaveLength(1);
		expect(result.failed).toEqual([
			expect.objectContaining({ index: 1, message: expect.stringContaining('FEATURE_PRICE_TIERS') })
		]);
		expect(written).toHaveLength(1);
	});

	it('lets a plain, atomic or GraphQL batch change the amount of a stored tier while FEATURE_PRICE_TIERS is off', async () => {
		const { prices, written } = servicesEnabling();
		const resolver = new ProductPriceResolver(prices);
		const amountOnly = { id: ACME_TIER_PRICE, currency: 'USD', amount: '8.000000' };

		const plain = await prices.bulkUpsert({ items: [amountOnly] as never });
		const atomic = await prices.bulkUpsert({ atomic: true, items: [amountOnly] as never });
		const graphql = await resolver.bulkUpsertProductPrices({ items: [amountOnly] } as never);

		expect(plain.failed).toEqual([]);
		expect(atomic.failed).toEqual([]);
		expect(graphql.failedCount).toBe(0);
		expect(written).toEqual([
			expect.objectContaining({ id: ACME_TIER_PRICE, amount: '8.000000', minQuantity: '10' }),
			expect.objectContaining({ id: ACME_TIER_PRICE, amount: '8.000000', minQuantity: '10' }),
			expect.objectContaining({ id: ACME_TIER_PRICE, amount: '8.000000', minQuantity: '10' })
		]);
	});

	it('still refuses a batch row that states a bound of a stored tier while FEATURE_PRICE_TIERS is off', async () => {
		const { prices, written } = servicesEnabling();
		const withNewBound = { id: ACME_TIER_PRICE, currency: 'USD', amount: '8.000000', minQuantity: '20' };

		const plain = await prices.bulkUpsert({ items: [withNewBound] as never });
		const atomic = await writeOutcome(() => prices.bulkUpsert({ atomic: true, items: [withNewBound] as never }));

		expect(plain.failed).toEqual([
			expect.objectContaining({ index: 0, message: expect.stringContaining('FEATURE_PRICE_TIERS') })
		]);
		expect((atomic as Error).message).toMatch(/PRICE_BULK_INVALID: row 0 .*FEATURE_PRICE_TIERS/);
		expect(written).toEqual([]);
	});

	it('refuses a list in another currency with a 400 naming FEATURE_MULTI_CURRENCY, and writes one without a currency', async () => {
		const { lists, written } = servicesEnabling();

		const refused = await writeOutcome(() =>
			lists.createOne({ name: 'Wholesale EU', code: 'WHOLESALE-EU', currency: 'EUR' })
		);
		await lists.createOne({ name: 'Wholesale', code: 'WHOLESALE' });

		expect(refused).toBeInstanceOf(BadRequestException);
		expect((refused as Error).message).toContain('FEATURE_MULTI_CURRENCY');
		expect(written).toEqual([expect.objectContaining({ code: 'WHOLESALE' })]);
	});

	it('writes the foreign-currency list once FEATURE_MULTI_CURRENCY is on', async () => {
		const { lists, written } = servicesEnabling(PricingFeatures.MULTI_CURRENCY);

		await lists.createOne({ name: 'Wholesale EU', code: 'WHOLESALE-EU', currency: 'EUR' });

		expect(written).toHaveLength(1);
	});
});

describe('PricingAuthoringGate', () => {
	it('reads no code and no organization for a write that states neither a band nor a currency', async () => {
		const featureService = { isFeatureEnabledIn: jest.fn(async () => false) };
		const manager = { findOne: jest.fn(async () => null) };
		const gate = new PricingAuthoringGate(featureService as unknown as FeatureService);

		await gate.assertTiersAllowed({ minQuantity: null, maxQuantity: undefined }, ACME_ORGANIZATION);
		await gate.assertCurrencyAllowed({}, ACME_ORGANIZATION, manager as never);

		expect(featureService.isFeatureEnabledIn).not.toHaveBeenCalled();
		expect(manager.findOne).not.toHaveBeenCalled();
	});
});

describe('a tenant administrator writing a list or a price of a sibling organization', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(ACME);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ACME_ORGANIZATION);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);
	});

	afterEach(() => jest.restoreAllMocks());

	it('compares the currency of a list with the organization that owns it, not the one selected on the request', async () => {
		const { lists, written } = servicesEnabling();

		const refused = await writeOutcome(() => lists.updateOne(EURO_LIST, { currency: 'USD' }));
		await lists.updateOne(EURO_LIST, { currency: 'EUR' });

		expect(refused).toBeInstanceOf(BadRequestException);
		expect((refused as Error).message).toContain('FEATURE_MULTI_CURRENCY');
		expect(written).toEqual([expect.objectContaining({ id: EURO_LIST, currency: 'EUR' })]);
	});

	it('reads FEATURE_MULTI_CURRENCY of the organization that owns the list', async () => {
		const onForTheOwner = servicesEnablingPerOrganization({
			[EURO_ORGANIZATION]: [PricingFeatures.MULTI_CURRENCY]
		});
		const onForTheCaller = servicesEnablingPerOrganization({
			[ACME_ORGANIZATION]: [PricingFeatures.MULTI_CURRENCY]
		});

		await onForTheOwner.lists.updateOne(EURO_LIST, { currency: 'USD' });
		const refused = await writeOutcome(() => onForTheCaller.lists.updateOne(EURO_LIST, { currency: 'USD' }));

		expect(onForTheOwner.written).toHaveLength(1);
		expect((refused as Error).message).toContain('FEATURE_MULTI_CURRENCY');
	});

	it('compares the currency of a price with the organization that owns it', async () => {
		const { prices, written } = servicesEnabling();

		const refused = await writeOutcome(() => prices.updateOne(EURO_PRICE, { currency: 'USD' }));
		await prices.updateOne(EURO_PRICE, { currency: 'EUR' });

		expect((refused as Error).message).toContain('FEATURE_MULTI_CURRENCY');
		expect(written).toEqual([expect.objectContaining({ id: EURO_PRICE, currency: 'EUR' })]);
	});

	it('reads FEATURE_PRICE_TIERS of the organization that owns the price', async () => {
		const onForTheOwner = servicesEnablingPerOrganization({ [EURO_ORGANIZATION]: [PricingFeatures.PRICE_TIERS] });
		const onForTheCaller = servicesEnablingPerOrganization({ [ACME_ORGANIZATION]: [PricingFeatures.PRICE_TIERS] });

		await onForTheOwner.prices.updateOne(EURO_PRICE, { minQuantity: '5' });
		const refused = await writeOutcome(() => onForTheCaller.prices.updateOne(EURO_PRICE, { minQuantity: '5' }));

		expect(onForTheOwner.written).toHaveLength(1);
		expect((refused as Error).message).toContain('FEATURE_PRICE_TIERS');
	});
});
