/**
 * `FEATURE_FULFILLMENT` on every fulfilment route and root field, read by the platform's own `FeatureFlagGuard`.
 *
 * Every route handler of the five controllers, the CRUD routes they inherit included, and every query, mutation and
 * subscription of the four resolvers goes through the guard under each state of the codes it reads. Only the feature
 * resolution and the cache are doubled. Which tenants have the code on after the release is the data step's half,
 * pinned on SQLite in `../database/fulfillment-migrations.spec.ts`.
 *
 * The order package is doubled for the reason `soft-delete.spec.ts` states: the fulfilment service reaches it for
 * collaborators no gate reads.
 */
jest.mock('@gauzy/plugin-order', () => ({
	OrderLineService: class OrderLineService {},
	OrderModule: class OrderModule {}
}));

import { ExecutionContext, NotFoundException, Type } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { RESOLVER_TYPE_METADATA } from '@nestjs/graphql/dist/graphql.constants';
import { FEATURE_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import { FEATURE_GRAPHQL, FeatureFlagGuard, FeatureModule, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { FEATURE_FULFILLMENT } from '../fulfillment.features';
import { FulfillmentModule } from '../fulfillment.module';
import { FulfillmentController } from '../fulfillment/fulfillment.controller';
import { FulfillmentLineController } from '../fulfillment-line/fulfillment-line.controller';
import { ShippingOptionController } from '../shipping-option/shipping-option.controller';
import { ShippingProfileController } from '../shipping-profile/shipping-profile.controller';
import { ShippingProfileVariantController } from '../shipping-profile-variant/shipping-profile-variant.controller';
import { ShippingOptionService } from '../shipping-option/shipping-option.service';
import { ReturnShipmentService } from '../return-shipment/return-shipment.service';
import { WarehouseFulfillmentService } from '../warehouse-fulfillment/warehouse-fulfillment.service';
import { fulfillmentResolvers } from '.';

type Outcome = 'served' | 'refused';

const CONTROLLERS: Array<Type<unknown>> = [
	FulfillmentController,
	FulfillmentLineController,
	ShippingOptionController,
	ShippingProfileController,
	ShippingProfileVariantController
];

const RESOLVERS: Array<Type<unknown>> = fulfillmentResolvers;

const ROOT_TYPES = new Set(['Query', 'Mutation', 'Subscription']);

/** The methods of a class and of every class it extends that the predicate accepts, by name. */
function methodsOf(target: Type<unknown>, accepts: (method: object) => boolean): string[] {
	const names = new Set<string>();
	let prototype = target.prototype;

	while (prototype && prototype !== Object.prototype) {
		for (const name of Object.getOwnPropertyNames(prototype)) {
			const method = Object.getOwnPropertyDescriptor(prototype, name)?.value;
			const isHandler = typeof method === 'function' && name !== 'constructor';

			if (isHandler && accepts(method)) {
				names.add(name);
			}
		}
		prototype = Object.getPrototypeOf(prototype);
	}

	return [...names].sort();
}

function routesOf(controller: Type<unknown>): string[] {
	return methodsOf(controller, (method) => Reflect.getMetadata(PATH_METADATA, method) !== undefined);
}

/** Field resolvers are left out: the GraphQL module runs no guard on them. */
function rootFieldsOf(resolver: Type<unknown>): string[] {
	return methodsOf(resolver, (method) => ROOT_TYPES.has(Reflect.getMetadata(RESOLVER_TYPE_METADATA, method)));
}

function contextOf(target: Type<unknown>, handler: string, type: 'http' | 'graphql'): ExecutionContext {
	const request = { method: 'GET', url: `/${handler}` };
	const resolverArguments = [undefined, undefined, undefined, { fieldName: handler }];

	return {
		getType: () => type,
		getClass: () => target,
		getHandler: () => target.prototype[handler],
		getArgByIndex: (index: number) => resolverArguments[index],
		switchToHttp: () => ({ getRequest: () => request })
	} as unknown as ExecutionContext;
}

/** The platform's guard, with a fresh cache and a tenant whose enabled codes are the ones given. */
function guardFor(enabledCodes: unknown[]): FeatureFlagGuard {
	const cached = new Map<string, unknown>();
	const cache = {
		get: async (key: string) => cached.get(key),
		set: async (key: string, value: unknown) => {
			cached.set(key, value);
		}
	};
	const features = { isFeatureEnabled: async (code: unknown) => enabledCodes.includes(code) };

	return new FeatureFlagGuard(cache as never, new Reflector(), features as never);
}

async function outcomeOf(guard: FeatureFlagGuard, context: ExecutionContext): Promise<Outcome> {
	try {
		await guard.canActivate(context);
		return 'served';
	} catch (error) {
		if (error instanceof NotFoundException) {
			return 'refused';
		}
		throw error;
	}
}

/** What the guard answers each handler, by name, so a failure names the handler that answered wrong. */
async function outcomes(
	target: Type<unknown>,
	handlers: string[],
	type: 'http' | 'graphql',
	enabledCodes: unknown[]
): Promise<Record<string, Outcome>> {
	const guard = guardFor(enabledCodes);
	const answered: Record<string, Outcome> = {};

	for (const handler of handlers) {
		answered[handler] = await outcomeOf(guard, contextOf(target, handler, type));
	}

	return answered;
}

function every(handlers: string[], outcome: Outcome): Record<string, Outcome> {
	return Object.fromEntries(handlers.map((handler) => [handler, outcome]));
}

describe('FEATURE_FULFILLMENT on the fulfilment routes', () => {
	describe.each(CONTROLLERS)('%p', (controller) => {
		const routes = routesOf(controller);

		it('answers 404 on every route while the code is off', async () => {
			expect(routes.length).toBeGreaterThan(0);
			expect(await outcomes(controller, routes, 'http', [FEATURE_GRAPHQL])).toEqual(every(routes, 'refused'));
		});

		it('lets every route through while the code is on', async () => {
			expect(await outcomes(controller, routes, 'http', [FEATURE_FULFILLMENT])).toEqual(every(routes, 'served'));
		});
	});

	describe.each(RESOLVERS)('%p', (resolver) => {
		const fields = rootFieldsOf(resolver);

		it('refuses every root field while the code is off and GraphQL is on', async () => {
			expect(fields.length).toBeGreaterThan(0);
			expect(await outcomes(resolver, fields, 'graphql', [FEATURE_GRAPHQL])).toEqual(every(fields, 'refused'));
		});

		it('refuses every root field while GraphQL is off and the code is on', async () => {
			expect(await outcomes(resolver, fields, 'graphql', [FEATURE_FULFILLMENT])).toEqual(
				every(fields, 'refused')
			);
		});

		it('serves every root field while both codes are on', async () => {
			expect(await outcomes(resolver, fields, 'graphql', [FEATURE_GRAPHQL, FEATURE_FULFILLMENT])).toEqual(
				every(fields, 'served')
			);
		});
	});

	it.each([
		...CONTROLLERS.map((target) => ({ target, codes: [FEATURE_FULFILLMENT] })),
		...RESOLVERS.map((target) => ({ target, codes: [FEATURE_GRAPHQL, FEATURE_FULFILLMENT] }))
	])('$target.name states its codes, checked after the tenant and permission guards', ({ target, codes }) => {
		expect(featureFlagsOf(Reflect.getOwnMetadata(FEATURE_METADATA, target))).toEqual(codes);
		expect(Reflect.getMetadata(GUARDS_METADATA, target)).toEqual([
			TenantPermissionGuard,
			PermissionGuard,
			FeatureFlagGuard
		]);
	});

	it('lets no route or root field state codes of its own, so the class codes gate every one', () => {
		// A handler's own codes replace its class's, so a handler that stated one would skip this gate.
		const handlers = [
			...CONTROLLERS.map((target) => ({ target, names: routesOf(target) })),
			...RESOLVERS.map((target) => ({ target, names: rootFieldsOf(target) }))
		];

		for (const { target, names } of handlers) {
			const restated = names.filter((name) => Reflect.hasOwnMetadata(FEATURE_METADATA, target.prototype[name]));

			expect([target.name, restated]).toEqual([target.name, []]);
		}
	});

	it('leaves ungated the services that carts, orders, returns and warehouses reach in process', () => {
		// A cart prices its delivery through `ShippingOptionService` bound to its rate port, never through a route,
		// so its checkout keeps offering shipping options whatever this code says.
		for (const service of [ShippingOptionService, ReturnShipmentService, WarehouseFulfillmentService]) {
			const methods = methodsOf(service, () => true);
			const gatedMethods = methods.filter((name) =>
				Reflect.hasMetadata(FEATURE_METADATA, service.prototype[name])
			);

			expect([service.name, Reflect.hasMetadata(FEATURE_METADATA, service), gatedMethods]).toEqual([
				service.name,
				false,
				[]
			]);
		}
	});

	it('imports the feature module into the module that hosts the guarded classes', () => {
		expect(Reflect.getMetadata('imports', FulfillmentModule)).toContain(FeatureModule);
	});
});
