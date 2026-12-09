/**
 * `FEATURE_ORDER` on every order controller and resolver.
 *
 * The routes are served over HTTP by a Nest application built from the eleven real controllers and the kernel's
 * real `FeatureFlagGuard`; the tenant and permission guards let every request through, so the feature gate is the
 * only decision left. The services are doubles answering what they were asked, which is what "the same answer with
 * the code on" is compared against. The feature resolution is doubled too: which tenant gets which toggle is the
 * data steps' half, pinned in `database/order-feature-toggles.spec.ts` on a real database.
 *
 * The controllers and resolvers are loaded over the real kernel barrel, as the purchasing feature-gate spec does.
 */
import { INestApplication, NotFoundException, Type } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { FEATURE_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import {
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	FeatureModule,
	FeatureService,
	PermissionGuard,
	TenantPermissionGuard
} from '@gauzy/core';
import { OrderFeatures } from './order.features';
import { OrderModule } from './order.module';
import { ORDER_FEATURE_CODE } from './database/order-feature-toggles';
import { OrderController } from './order/order.controller';
import { OrderAddressController } from './order-address/order-address.controller';
import { OrderChangeController } from './order-change/order-change.controller';
import { OrderChangeActionController } from './order-change-action/order-change-action.controller';
import { OrderCreditLineController } from './order-credit-line/order-credit-line.controller';
import { OrderHistoryController } from './order-history/order-history.controller';
import { OrderLineController } from './order-line/order-line.controller';
import { OrderLineInvoiceController } from './order-line-invoice/order-line-invoice.controller';
import { OrderShippingMethodController } from './order-shipping-method/order-shipping-method.controller';
import { OrderSummaryController } from './order-summary/order-summary.controller';
import { OrderTransactionController } from './order-transaction/order-transaction.controller';
import { OrderResolver } from './graphql/order.resolver';
import { OrderChangeResolver } from './graphql/order-change.resolver';
import { OrderLineResolver } from './graphql/order-line.resolver';
import { OrderLineInvoiceResolver } from './graphql/order-line-invoice.resolver';
import { OrderSubscriptionResolver } from './graphql/order-subscription.resolver';

const ORDER_APPROVALS = 'FEATURE_ORDER_APPROVALS';

const ORDER_ID = '00000000-0000-4000-8000-000000000101';

/** Each controller with the base path its routes are served under. */
const CONTROLLERS: Array<[Type<unknown>, string]> = [
	[OrderController, '/orders'],
	[OrderAddressController, '/order-addresses'],
	[OrderChangeController, '/order-changes'],
	[OrderChangeActionController, '/order-change-actions'],
	[OrderCreditLineController, '/order-credit-lines'],
	[OrderHistoryController, '/order-history'],
	[OrderLineController, '/order-lines'],
	[OrderLineInvoiceController, '/order-line-invoices'],
	[OrderShippingMethodController, '/order-shipping-methods'],
	[OrderSummaryController, '/order-summaries'],
	[OrderTransactionController, '/order-transactions']
];

const RESOLVERS: Array<Type<unknown>> = [
	OrderResolver,
	OrderChangeResolver,
	OrderLineResolver,
	OrderLineInvoiceResolver,
	OrderSubscriptionResolver
];

/** What a tenant's toggles answer, by code; a code not listed is off. */
let toggles: Record<string, boolean> = {};

const featureService = {
	isFeatureEnabled: jest.fn(async (code: string) => toggles[code] === true)
};

const cachedFlags = new Map<string, unknown>();

const cacheManager = {
	get: async (key: string) => cachedFlags.get(key),
	set: async (key: string, value: unknown) => {
		cachedFlags.set(key, value);
	},
	del: async (key: string) => {
		cachedFlags.delete(key);
	}
};

/** Every call a service double received, as `<service>.<method>`. */
const serviceCalls: Array<{ call: string; args: unknown[] }> = [];

/** The names Nest probes on a provider for its lifecycle and for a promise; a double does not answer them. */
const NOT_A_METHOD = new Set(['then', 'constructor', 'beforeApplicationShutdown']);

function isServiceMethod(name: string | symbol): name is string {
	const isText = typeof name === 'string';
	const isLifecycleHook = isText && name.startsWith('on');

	return isText && !isLifecycleHook && !NOT_A_METHOD.has(name);
}

/** The version every record a double answers carries, which a write states back in `If-Match`. */
const VERSION = 3;

/**
 * A service that answers every method with the call it received, so a route's body says what the service said.
 *
 * @param token The class the controller injects.
 */
function serviceDouble(token: unknown): unknown {
	const service = (token as { name?: string })?.name ?? String(token);

	return new Proxy(
		{},
		{
			get: (_target, name) => {
				if (!isServiceMethod(name)) {
					return undefined;
				}
				return async (...args: unknown[]) => {
					serviceCalls.push({ call: `${service}.${name}`, args });
					return { answeredBy: `${service}.${name}`, version: VERSION };
				};
			}
		}
	);
}

function setToggles(next: Record<string, boolean>): void {
	toggles = next;
	cachedFlags.clear();
}

describe('FEATURE_ORDER gates every order route', () => {
	let app: INestApplication;

	beforeAll(async () => {
		const allow = { canActivate: () => true };
		const moduleRef = await Test.createTestingModule({
			controllers: CONTROLLERS.map(([controller]) => controller),
			providers: [
				{ provide: FeatureService, useValue: featureService },
				{ provide: CACHE_MANAGER, useValue: cacheManager }
			]
		})
			.useMocker(serviceDouble)
			.overrideGuard(TenantPermissionGuard)
			.useValue(allow)
			.overrideGuard(PermissionGuard)
			.useValue(allow)
			.compile();

		app = moduleRef.createNestApplication();
		await app.init();
	});

	afterAll(async () => {
		await app?.close();
	});

	beforeEach(() => {
		serviceCalls.length = 0;
		featureService.isFeatureEnabled.mockClear();
	});

	describe('over HTTP', () => {
		it.each(CONTROLLERS.map(([, path]) => path))(
			'%s answers 404 with the code off and reaches no service',
			async (path) => {
				setToggles({ [ORDER_APPROVALS]: true });

				const response = await request(app.getHttpServer()).get(`${path}/${ORDER_ID}`);

				expect(response.status).toBe(404);
				expect(response.body.message).toBe(`Cannot GET ${path}/${ORDER_ID}`);
				expect(serviceCalls).toEqual([]);
			}
		);

		it.each(CONTROLLERS.map(([, path]) => path))(
			'%s answers what its service answers with the code on',
			async (path) => {
				setToggles({ [ORDER_FEATURE_CODE]: true });

				const response = await request(app.getHttpServer()).get(`${path}/${ORDER_ID}`);
				const handlerCall = serviceCalls[serviceCalls.length - 1];

				// A versioned read also reads the record's version before the handler runs.
				expect(response.status).toBe(200);
				expect(response.body).toEqual({ answeredBy: handlerCall.call, version: VERSION });
				expect(serviceCalls.every(({ args }) => args[0] === ORDER_ID)).toBe(true);
			}
		);

		it('confirms a placed order through approve with FEATURE_ORDER_APPROVALS off', async () => {
			setToggles({ [ORDER_FEATURE_CODE]: true, [ORDER_APPROVALS]: false });

			const response = await request(app.getHttpServer())
				.post(`/orders/${ORDER_ID}/approve`)
				.set('If-Match', `"${VERSION}"`);

			expect(response.status).toBe(200);
			expect(response.body).toEqual({ answeredBy: 'OrderService.confirm', version: VERSION });
			expect(serviceCalls.map(({ call }) => call)).toEqual([
				'OrderService.findOneByIdString',
				'OrderService.confirm'
			]);
			expect(serviceCalls[1].args.slice(0, 2)).toEqual([ORDER_ID, 'STAFF']);
			expect(featureService.isFeatureEnabled).not.toHaveBeenCalledWith(ORDER_APPROVALS);
		});

		it('files an approval request through request-approval with FEATURE_ORDER_APPROVALS off', async () => {
			setToggles({ [ORDER_FEATURE_CODE]: true, [ORDER_APPROVALS]: false });

			const response = await request(app.getHttpServer())
				.post(`/orders/${ORDER_ID}/request-approval`)
				.set('If-Match', `"${VERSION}"`)
				.send({ note: 'Marie needs it by Friday' });

			expect(response.status).toBe(200);
			expect(response.body).toEqual({ answeredBy: 'OrderService.requestApproval', version: VERSION });
			expect(serviceCalls.map(({ call }) => call)).toEqual([
				'OrderService.findOneByIdString',
				'OrderService.requestApproval'
			]);
			expect(serviceCalls[1].args.slice(0, 2)).toEqual([ORDER_ID, 'Marie needs it by Friday']);
			expect(featureService.isFeatureEnabled).not.toHaveBeenCalledWith(ORDER_APPROVALS);
		});

		it('refuses approve and request-approval with FEATURE_ORDER off, whatever FEATURE_ORDER_APPROVALS says', async () => {
			setToggles({ [ORDER_APPROVALS]: true });

			const approve = await request(app.getHttpServer()).post(`/orders/${ORDER_ID}/approve`);
			const requestApproval = await request(app.getHttpServer()).post(`/orders/${ORDER_ID}/request-approval`);

			expect(approve.status).toBe(404);
			expect(requestApproval.status).toBe(404);
			expect(serviceCalls).toEqual([]);
		});
	});

	describe('over GraphQL', () => {
		const guard = new FeatureFlagGuard(cacheManager as never, new Reflector(), featureService as never);

		/** A GraphQL execution context for one field: its fourth argument is the field's resolve info. */
		function graphqlContext(resolver: Type<unknown>, field: string) {
			const resolveInfo = { fieldName: field };
			const args = [undefined, undefined, undefined, resolveInfo];

			return {
				getType: () => 'graphql',
				getClass: () => resolver,
				getHandler: () => (resolver.prototype as Record<string, unknown>)[field],
				getArgByIndex: (index: number) => args[index]
			} as never;
		}

		it.each([
			[OrderResolver, 'orders'],
			[OrderResolver, 'confirmOrder'],
			[OrderResolver, 'requestOrderApproval'],
			[OrderChangeResolver, 'orderChanges'],
			[OrderLineResolver, 'softDeleteOrderLine'],
			[OrderLineInvoiceResolver, 'recordOrderLineInvoice'],
			[OrderSubscriptionResolver, 'checkoutCompleted']
		])('%p.%s is refused with FEATURE_ORDER off and served with it on', async (resolver, field) => {
			setToggles({ [FEATURE_GRAPHQL]: true, [ORDER_APPROVALS]: true });
			await expect(guard.canActivate(graphqlContext(resolver, field))).rejects.toThrow(
				new NotFoundException(`Cannot query field ${field}`)
			);

			setToggles({ [FEATURE_GRAPHQL]: true, [ORDER_FEATURE_CODE]: true });
			await expect(guard.canActivate(graphqlContext(resolver, field))).resolves.toBe(true);
			expect(featureService.isFeatureEnabled).not.toHaveBeenCalledWith(ORDER_APPROVALS);
		});
	});

	describe('as declared', () => {
		it('states FEATURE_ORDER on each controller, behind the feature guard', () => {
			for (const [controller] of CONTROLLERS) {
				expect(featureFlagsOf(Reflect.getOwnMetadata(FEATURE_METADATA, controller))).toEqual([
					OrderFeatures.ORDER
				]);
				expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toContain(FeatureFlagGuard);
			}
		});

		it('states the GraphQL endpoint and FEATURE_ORDER on each resolver', () => {
			for (const resolver of RESOLVERS) {
				expect(featureFlagsOf(Reflect.getOwnMetadata(FEATURE_METADATA, resolver))).toEqual([
					FEATURE_GRAPHQL,
					OrderFeatures.ORDER
				]);
				expect(Reflect.getMetadata(GUARDS_METADATA, resolver)).toContain(FeatureFlagGuard);
			}
		});

		it('lets no handler state codes of its own, so the class codes gate every one', () => {
			for (const target of [...CONTROLLERS.map(([controller]) => controller), ...RESOLVERS]) {
				const prototype = target.prototype as Record<string, unknown>;
				const handlers = Object.getOwnPropertyNames(prototype).filter((name) => name !== 'constructor');

				for (const handler of handlers) {
					expect([
						target.name,
						handler,
						Reflect.getOwnMetadata(FEATURE_METADATA, prototype[handler] as object)
					]).toEqual([target.name, handler, undefined]);
				}
			}
		});

		it('gates on the code the data steps switch on', () => {
			expect(String(OrderFeatures.ORDER)).toBe(ORDER_FEATURE_CODE);
		});

		it('imports the feature module into the module that hosts the guarded controllers', () => {
			// The guard is a provider of the controllers' own module: without the import Nest cannot resolve the
			// feature service and the application does not boot.
			expect(Reflect.getMetadata('imports', OrderModule)).toContain(FeatureModule);
			expect(Reflect.getMetadata('controllers', OrderModule)).toEqual(
				expect.arrayContaining(CONTROLLERS.map(([controller]) => controller))
			);
		});
	});
});
