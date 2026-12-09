/**
 * `POST /orders/:id/confirmation/send`, the resend of an order's confirmation.
 *
 * The route is served over HTTP by a Nest application built from the real controller and the kernel's real
 * `FeatureFlagGuard`; the tenant and permission guards let every request through, so the feature gate is the only
 * decision left (and, in the rate-limit suite, `@nestjs/throttler`'s guard, as the app registers it globally). The
 * service is a double answering what it was asked, and the feature resolution is doubled too. The controller is
 * loaded over the real kernel barrel, as the order feature-gate spec loads the order controllers.
 */
import * as fs from 'fs';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { APP_GUARD } from '@nestjs/core';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { THROTTLER_LIMIT, THROTTLER_TTL } from '@nestjs/throttler/dist/throttler.constants';
import * as request from 'supertest';
import { FEATURE_METADATA, PERMISSIONS_METADATA } from '@gauzy/constants';
import { featureFlagsOf } from '@gauzy/common';
import { FeatureFlagGuard, FeatureModule, FeatureService, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { OrderModule } from '../order.module';
import { OrderPlatformAdaptersModule } from '../order-platform-adapters.module';
import { ORDER_PERMISSIONS } from '../order.permissions';
import { OrderConfirmationController } from './order-confirmation.controller';
import { OrderConfirmationModule } from './order-confirmation.module';
import { OrderConfirmationService } from './order-confirmation.service';

const ORDER_FEATURE_CODE = 'FEATURE_ORDER';

const ORDER_ID = '00000000-0000-4000-8000-000000000101';

const ROUTE = `/orders/${ORDER_ID}/confirmation/send`;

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

const confirmationService = {
	send: jest.fn(async (_orderId: string) => ({
		sent: true,
		recipient: 'marie@acme.test'
	}))
};

function setToggles(next: Record<string, boolean>): void {
	toggles = next;
	cachedFlags.clear();
}

/** The source files of the order package that ship, with the path each is read from. */
function packageSources(): Array<{ file: string; source: string }> {
	const root = path.join(__dirname, '..');
	const files: string[] = [];
	const walk = (directory: string): void => {
		for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
			const entryPath = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				walk(entryPath);
			} else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
				files.push(entryPath);
			}
		}
	};
	walk(root);
	return files.map((file) => ({
		file: path.relative(root, file).replace(/\\/g, '/'),
		source: fs.readFileSync(file, 'utf8')
	}));
}

describe('POST /orders/:id/confirmation/send', () => {
	let app: INestApplication;

	beforeAll(async () => {
		const allow = { canActivate: () => true };
		const moduleRef = await Test.createTestingModule({
			controllers: [OrderConfirmationController],
			providers: [
				{ provide: OrderConfirmationService, useValue: confirmationService },
				{ provide: FeatureService, useValue: featureService },
				{ provide: CACHE_MANAGER, useValue: cacheManager }
			]
		})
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
		confirmationService.send.mockClear();
	});

	describe('over HTTP', () => {
		it('answers 404 with FEATURE_ORDER off and emails nothing', async () => {
			setToggles({});

			const response = await request(app.getHttpServer()).post(ROUTE).send({});

			expect(response.status).toBe(404);
			expect(response.body.message).toBe(`Cannot POST ${ROUTE}`);
			expect(confirmationService.send).not.toHaveBeenCalled();
		});

		it("sends to the order's own address with FEATURE_ORDER on, and answers what the service answered", async () => {
			setToggles({ [ORDER_FEATURE_CODE]: true });

			const response = await request(app.getHttpServer()).post(ROUTE).send({});
			const withoutBody = await request(app.getHttpServer()).post(ROUTE);

			expect(response.status).toBe(200);
			expect(response.body).toEqual({ sent: true, recipient: 'marie@acme.test' });
			expect(withoutBody.status).toBe(200);
			// The service is handed the order and nothing else: there is no address for it to prefer.
			expect(confirmationService.send.mock.calls).toStrictEqual([[ORDER_ID], [ORDER_ID]]);
		});

		it.each([{ email: 'attacker@evil.test' }, { email: 'marie at acme' }, { recipient: 'attacker@evil.test' }])(
			'refuses a body naming an address (%p) with 400, and emails nothing',
			async (body) => {
				setToggles({ [ORDER_FEATURE_CODE]: true });

				const response = await request(app.getHttpServer()).post(ROUTE).send(body);

				expect(response.status).toBe(400);
				expect(response.body.message).toEqual([`property ${Object.keys(body)[0]} should not exist`]);
				expect(confirmationService.send).not.toHaveBeenCalled();
			}
		);
	});

	describe('rate limited', () => {
		let throttled: INestApplication;

		beforeAll(async () => {
			const allow = { canActivate: () => true };
			// A global limit far above the route's, as the shipped `THROTTLE_LIMIT` is: the route's own limit decides.
			const moduleRef = await Test.createTestingModule({
				imports: [ThrottlerModule.forRoot([{ limit: 1000, ttl: 60000 }])],
				controllers: [OrderConfirmationController],
				providers: [
					{ provide: APP_GUARD, useClass: ThrottlerGuard },
					{ provide: OrderConfirmationService, useValue: confirmationService },
					{ provide: FeatureService, useValue: featureService },
					{ provide: CACHE_MANAGER, useValue: cacheManager }
				]
			})
				.overrideGuard(TenantPermissionGuard)
				.useValue(allow)
				.overrideGuard(PermissionGuard)
				.useValue(allow)
				.compile();

			throttled = moduleRef.createNestApplication();
			await throttled.init();
		});

		afterAll(async () => {
			await throttled?.close();
		});

		it('sends at most 5 confirmations a minute per caller, and answers 429 after that without emailing', async () => {
			setToggles({ [ORDER_FEATURE_CODE]: true });

			const statuses: number[] = [];
			for (let attempt = 0; attempt < 6; attempt++) {
				statuses.push((await request(throttled.getHttpServer()).post(ROUTE).send({})).status);
			}

			expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
			expect(confirmationService.send).toHaveBeenCalledTimes(5);
		});

		it('states 5 calls a minute on the route', () => {
			const handler = OrderConfirmationController.prototype.send;

			expect(Reflect.getMetadata(`${THROTTLER_LIMIT}default`, handler)).toBe(5);
			expect(Reflect.getMetadata(`${THROTTLER_TTL}default`, handler)).toBe(60000);
		});
	});

	describe('as declared', () => {
		it('states FEATURE_ORDER behind the feature guard, and ORDERS_EDIT, as the order controllers do', () => {
			expect(featureFlagsOf(Reflect.getOwnMetadata(FEATURE_METADATA, OrderConfirmationController))).toEqual([
				ORDER_FEATURE_CODE
			]);
			expect(Reflect.getMetadata(GUARDS_METADATA, OrderConfirmationController)).toEqual([
				TenantPermissionGuard,
				PermissionGuard,
				FeatureFlagGuard
			]);
			expect(Reflect.getMetadata(PERMISSIONS_METADATA, OrderConfirmationController)).toEqual([
				ORDER_PERMISSIONS.ORDERS_EDIT
			]);
		});

		it('is hosted where the routes are served and never by the order module, which the worker hosts', () => {
			expect(Reflect.getMetadata('controllers', OrderConfirmationModule)).toEqual([OrderConfirmationController]);
			expect(Reflect.getMetadata('imports', OrderConfirmationModule)).toContain(FeatureModule);
			expect(Reflect.getMetadata('imports', OrderPlatformAdaptersModule)).toContain(OrderConfirmationModule);
			expect(Reflect.getMetadata('imports', OrderModule)).not.toContain(OrderConfirmationModule);
		});

		it('emails no order when it is confirmed, whatever its source: the resend route and its GraphQL mutation are the only senders', () => {
			const sources = packageSources();
			const sendsTheEmail = sources.filter(({ source }) => source.includes('.sendOrderConfirmation('));
			const callsTheService = sources.filter(({ source }) => /confirmationService\.send\(/.test(source));
			const consumesEvents = sources.filter(({ source }) => /implements[^{]*\bIEventConsumer\b/.test(source));

			expect(sendsTheEmail.map(({ file }) => file)).toEqual(['order-confirmation/order-confirmation.service.ts']);
			expect(callsTheService.map(({ file }) => file)).toEqual([
				'order-confirmation/order-confirmation.controller.ts',
				'order-confirmation/order-confirmation.resolver.ts'
			]);
			expect(consumesEvents).toEqual([]);
		});
	});
});
