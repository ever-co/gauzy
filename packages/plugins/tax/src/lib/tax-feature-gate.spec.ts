import { ExecutionContext, NotFoundException, Type } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { featureFlagsOf } from '@gauzy/common';
import { FEATURE_METADATA } from '@gauzy/constants';
import { FeatureEnum } from '@gauzy/contracts';
import {
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	FeatureService,
	PermissionGuard,
	RequestContext,
	TenantPermissionGuard
} from '@gauzy/core';
import { isFeatureEnabledByDefault } from '@gauzy/core/src/lib/feature/feature-default-state';
import { TAX_FEATURE_ID, TaxFeatureDatabase } from './database/testing/tax-feature-database';
import { TaxCategoryResolver } from './graphql/resolvers/tax-category.resolver';
import { TaxRateResolver } from './graphql/resolvers/tax-rate.resolver';
import { TaxRegimeResolver } from './graphql/resolvers/tax-regime.resolver';
import { TaxCategoryController } from './tax-category/tax-category.controller';
import { TaxRateController } from './tax-rate/tax-rate.controller';
import { TaxRegimeController } from './tax-regime/tax-regime.controller';
import { TAX_FEATURES, TaxFeatures } from './tax.features';

/**
 * `FEATURE_TAX` gates every tax route and root field, and a tenant that holds tax data keeps them.
 *
 * The guard, the decorator and the feature resolution are the platform's own; only the cache, the service a
 * handler calls and the tables the resolution reads are doubled.
 */

/** The metadata key the GraphQL module writes `Query` or `Mutation` under on a root field's handler. */
const RESOLVER_TYPE_METADATA = 'graphql:resolver_type';

const CONTROLLERS = [TaxCategoryController, TaxRateController, TaxRegimeController];
const RESOLVERS = [TaxCategoryResolver, TaxRateResolver, TaxRegimeResolver];

type Handler = (...args: unknown[]) => unknown;

/** Every method on the class or its parents that the predicate accepts, by name. */
function handlerNames(target: Type<unknown>, accepts: (handler: Handler) => boolean): string[] {
	const names = new Set<string>();
	let prototype = target.prototype;
	while (prototype && prototype !== Object.prototype) {
		for (const name of Object.getOwnPropertyNames(prototype)) {
			const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value;
			const isMethod = typeof handler === 'function' && name !== 'constructor';
			if (isMethod && accepts(handler)) {
				names.add(name);
			}
		}
		prototype = Object.getPrototypeOf(prototype);
	}
	return [...names].sort();
}

/** The route handlers of a controller, the CRUD routes it inherits included. */
function routeNames(controller: Type<unknown>): string[] {
	return handlerNames(controller, (handler) => Reflect.getMetadata(PATH_METADATA, handler) !== undefined);
}

/** The `Query` and `Mutation` handlers of a resolver: the GraphQL module runs no guard on a field resolver. */
function rootFieldNames(resolver: Type<unknown>): string[] {
	return handlerNames(resolver, (handler) => Reflect.getMetadata(RESOLVER_TYPE_METADATA, handler) !== undefined);
}

function httpContext(controller: Type<unknown>, handler: string): ExecutionContext {
	return {
		getHandler: () => controller.prototype[handler],
		getClass: () => controller,
		getType: () => 'http',
		switchToHttp: () => ({ getRequest: () => ({ method: 'GET', url: `/tax/${handler}` }) })
	} as unknown as ExecutionContext;
}

function graphqlContext(resolver: Type<unknown>, field: string): ExecutionContext {
	return {
		getHandler: () => resolver.prototype[field],
		getClass: () => resolver,
		getType: () => 'graphql',
		getArgByIndex: () => ({ fieldName: field })
	} as unknown as ExecutionContext;
}

/** A guard over an empty cache, so every answer comes from the feature service it is given. */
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

/** A feature service that answers on for exactly the codes named. */
function enabling(...codes: FeatureEnum[]): Pick<FeatureService, 'isFeatureEnabled'> {
	return { isFeatureEnabled: async (flag: FeatureEnum) => codes.includes(flag) };
}

/** What the guard did: `true` when it let the request through, else what it threw. */
async function outcome(guard: FeatureFlagGuard, context: ExecutionContext): Promise<unknown> {
	try {
		return await guard.canActivate(context);
	} catch (error) {
		return error;
	}
}

describe('the tax feature gate', () => {
	it('is the module code the plugin contributes, on by default for a new tenant', () => {
		expect(String(TaxFeatures.TAX)).toBe('FEATURE_TAX');
		expect(TAX_FEATURES.map((feature) => feature.code)).toContain(String(TaxFeatures.TAX));
		expect(isFeatureEnabledByDefault(String(TaxFeatures.TAX))).toBe(true);
	});

	it.each(CONTROLLERS)('%p states FEATURE_TAX, checked after the two permission guards', (controller) => {
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, controller))).toEqual([TaxFeatures.TAX]);
		expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
	});

	it.each(RESOLVERS)('%p states the GraphQL code and FEATURE_TAX', (resolver) => {
		expect(featureFlagsOf(Reflect.getMetadata(FEATURE_METADATA, resolver))).toEqual([
			FEATURE_GRAPHQL,
			TaxFeatures.TAX
		]);
		expect(Reflect.getMetadata(GUARDS_METADATA, resolver)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
	});

	describe.each(CONTROLLERS)('%p', (controller) => {
		const routes = routeNames(controller);

		it('has routes to check', () => {
			expect(routes).toEqual(expect.arrayContaining(['create', 'update', 'delete', 'softRemove', 'softRecover']));
		});

		it('refuses every route with a 404 while FEATURE_TAX is off', async () => {
			const guard = guardOver(enabling(FEATURE_GRAPHQL));
			for (const route of routes) {
				expect(await outcome(guard, httpContext(controller, route))).toBeInstanceOf(NotFoundException);
			}
		});

		it('lets every route through while FEATURE_TAX is on', async () => {
			const guard = guardOver(enabling(TaxFeatures.TAX));
			for (const route of routes) {
				expect(await outcome(guard, httpContext(controller, route))).toBe(true);
			}
		});
	});

	describe.each(RESOLVERS)('%p', (resolver) => {
		const fields = rootFieldNames(resolver);

		it('has root fields to check', () => {
			expect(fields.length).toBeGreaterThan(0);
		});

		it('refuses every root field while FEATURE_TAX is off and GraphQL is on', async () => {
			const guard = guardOver(enabling(FEATURE_GRAPHQL));
			for (const field of fields) {
				expect(await outcome(guard, graphqlContext(resolver, field))).toBeInstanceOf(NotFoundException);
			}
		});

		it('refuses every root field while GraphQL is off and FEATURE_TAX is on', async () => {
			const guard = guardOver(enabling(TaxFeatures.TAX));
			for (const field of fields) {
				expect(await outcome(guard, graphqlContext(resolver, field))).toBeInstanceOf(NotFoundException);
			}
		});

		it('lets every root field through while both codes are on', async () => {
			const guard = guardOver(enabling(FEATURE_GRAPHQL, TaxFeatures.TAX));
			for (const field of fields) {
				expect(await outcome(guard, graphqlContext(resolver, field))).toBe(true);
			}
		});
	});

	describe('with FEATURE_TAX on, a route answers what it answered before', () => {
		const ID = '00000000-0000-4000-8000-000000000401';
		const guard = guardOver(enabling(TaxFeatures.TAX));

		it('updates a category', async () => {
			const updated = { id: ID, name: 'Reduced', code: 'REDUCED' };
			const service = { update: jest.fn(async () => updated) };
			const controller = new TaxCategoryController(service as never);

			expect(await outcome(guard, httpContext(TaxCategoryController, 'update'))).toBe(true);
			expect(await controller.update(ID, { name: 'Reduced' } as never)).toBe(updated);
			expect(service.update).toHaveBeenCalledWith(ID, { name: 'Reduced' });
		});

		it("lists a rate's parts", async () => {
			const parts = [{ id: 'part-1', position: 0 }];
			const service = { listParts: jest.fn(async () => parts) };
			const controller = new TaxRateController(service as never);

			expect(await outcome(guard, httpContext(TaxRateController, 'listParts'))).toBe(true);
			expect(await controller.listParts(ID)).toBe(parts);
		});

		it("lists a regime's rates", async () => {
			const rates = [{ taxRegimeId: ID, taxRateId: 'rate-1' }];
			const service = { listRates: jest.fn(async () => rates) };
			const controller = new TaxRegimeController(service as never);

			expect(await outcome(guard, httpContext(TaxRegimeController, 'listRates'))).toBe(true);
			expect(await controller.listRates(ID)).toBe(rates);
		});
	});
});

/** Acme holds a rate and switched the flag off, for the tenant and for one organization. */
const ACME = 'tenant-acme';
const ACME_ORGANIZATION = 'organization-acme';
/** Maple holds no tax data and switched the flag off. */
const MAPLE = 'tenant-maple';
/** Birch is created after the data step: onboarding gives it the catalogue's default. */
const BIRCH = 'tenant-birch';
/** Willow holds no tax data and has no toggle row at all. */
const WILLOW = 'tenant-willow';

interface IStoredToggle {
	tenantId: string;
	organizationId: string | null;
	featureId: string;
	isEnabled: number;
}

/**
 * The feature service the platform runs, reading the catalogue and the toggles from the database: the two
 * repository calls the resolution makes are answered with the rows a TypeORM read returns.
 */
function featureServiceOver(database: TaxFeatureDatabase): FeatureService {
	const catalogue = {
		findOneBy: async ({ code }: { code: string }) => {
			const rows = await database.dataSource.query(
				`SELECT "id", "code" FROM "feature" WHERE "code" = ? AND "deletedAt" IS NULL`,
				[code]
			);
			return rows[0] ?? null;
		}
	};
	const toggles = {
		find: async ({ where }: { where: { tenantId: string; featureId: string } }) => {
			const rows: IStoredToggle[] = await database.dataSource.query(
				`SELECT "tenantId", "organizationId", "featureId", "isEnabled" FROM "feature_organization" WHERE "tenantId" = ? AND "featureId" = ? AND "deletedAt" IS NULL`,
				[where.tenantId, where.featureId]
			);
			return rows.map((row) => ({ ...row, isEnabled: row.isEnabled === 1 }));
		}
	};
	return new FeatureService(catalogue as never, {} as never, toggles as never, {} as never);
}

describe('the tax routes of existing tenants once the guard applies', () => {
	let database: TaxFeatureDatabase;

	const actingIn = (tenantId: string, organizationId: string | null) => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(tenantId);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(organizationId);
	};

	const rateRouteOutcome = async (tenantId: string, organizationId: string | null) => {
		actingIn(tenantId, organizationId);
		const guard = guardOver(featureServiceOver(database));
		return await outcome(guard, httpContext(TaxRateController, 'findAll'));
	};

	beforeEach(async () => {
		database = await TaxFeatureDatabase.open();
		await database.addTenant(ACME);
		await database.addTenant(MAPLE);
		await database.addTenant(WILLOW);
		await database.addTaxRow('tax_rate', 'rate-acme', ACME);
		await database.addToggle('acme-tenant', ACME, false);
		await database.addToggle('acme-organization', ACME, false, { organizationId: ACME_ORGANIZATION });
		await database.addToggle('maple-tenant', MAPLE, false);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await database?.close();
	});

	it('would lose its routes to the guard alone', async () => {
		expect(await rateRouteOutcome(ACME, ACME_ORGANIZATION)).toBeInstanceOf(NotFoundException);
		expect(await rateRouteOutcome(ACME, null)).toBeInstanceOf(NotFoundException);
	});

	it('keeps its routes once the data step has run, in every organization and tenant-wide', async () => {
		await database.runDataStep('up');

		expect(await rateRouteOutcome(ACME, ACME_ORGANIZATION)).toBe(true);
		expect(await rateRouteOutcome(ACME, null)).toBe(true);
		expect(await rateRouteOutcome(ACME, 'organization-acme-other')).toBe(true);
	});

	it('leaves a tenant without tax data refused while its flag stays off', async () => {
		await database.runDataStep('up');

		expect(await rateRouteOutcome(MAPLE, null)).toBeInstanceOf(NotFoundException);
	});

	it('keeps the routes of a live tenant that has no toggle row, tax data or not', async () => {
		expect(await rateRouteOutcome(WILLOW, null)).toBeInstanceOf(NotFoundException);

		await database.runDataStep('up');

		expect(await rateRouteOutcome(WILLOW, null)).toBe(true);
	});

	it('opens the routes to a tenant created afterwards, whose toggle starts at the catalogue default', async () => {
		await database.runDataStep('up');
		await database.addTenant(BIRCH);
		await database.addToggle('birch-tenant', BIRCH, isFeatureEnabledByDefault(String(TaxFeatures.TAX)), {
			featureId: TAX_FEATURE_ID
		});

		expect(await rateRouteOutcome(BIRCH, null)).toBe(true);
	});
});
