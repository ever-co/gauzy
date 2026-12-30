/**
 * The `DateTime` inputs of the subscription document, read as the instants they name.
 *
 * The scalar hands a resolver an instant as the caller sent it: RFC 3339 text or a millisecond count, never a `Date`.
 * The services behind these fields compare and store instants as `Date`s, so each field reads what it was sent before
 * the service sees it. An instant left out stays out, and the service's own default (now) still applies.
 *
 * The billing fields run the subscription service's own calendar over one stored subscription: only its tables, and
 * the service calls the calendar hands the subscription to, are doubled. Opening a cycle runs the cycle ledger's own
 * period check, with only its table and the platform insert doubled.
 */

import { TenantAwareCrudService, VERSION_EXPECTATION_PROPERTY } from '@gauzy/core';
import { ISubscriptionBillingOutcome, SubscriptionBillingStatus, SubscriptionStatus } from '../../subscription.types';
import { SubscriptionBillingService } from '../../subscription-billing/subscription-billing.service';
import { Subscription } from '../../subscription/subscription.entity';
import { SubscriptionService } from '../../subscription/subscription.service';
import { sentInstantOf, withSentInstants } from '../wire';
import { SubscriptionBillingResolver } from './subscription-billing.resolver';
import { SubscriptionResolver } from './subscription.resolver';

const SUBSCRIPTION = '00000000-0000-4000-8000-000000000801';
const BILLING = '00000000-0000-4000-8000-000000000803';
const NOVEMBER_1 = new Date('2026-11-01T00:00:00.000Z');
const NOVEMBER_26 = new Date('2026-11-26T00:00:00.000Z');
const DECEMBER_26 = new Date('2026-12-26T00:00:00.000Z');

/** November 26 in each form the scalar hands a resolver. */
const SENT_FORMS: [string, string | number][] = [
	['RFC 3339 text', NOVEMBER_26.toISOString()],
	['RFC 3339 text with spaces around it', ` ${NOVEMBER_26.toISOString()} `],
	['date-time text with no zone', '2026-11-26T00:00:00'],
	['a millisecond count', NOVEMBER_26.getTime()]
];

/** A cycle the billing run charged. */
const BILLED: ISubscriptionBillingOutcome = {
	subscriptionId: SUBSCRIPTION,
	billingId: '00000000-0000-4000-8000-000000000802',
	status: SubscriptionBillingStatus.PAID,
	replayed: false,
	currency: 'USD'
};

/** The version a write states when it accepts any, and the operation context that carries it. */
const ANY_VERSION = { wildcard: true, versions: [] };
const ANY_VERSION_CONTEXT = { req: { [VERSION_EXPECTATION_PROPERTY]: ANY_VERSION } };

/**
 * The subscription service over one stored subscription, with the abandoned-change sweep every pass starts with left
 * out: it reads no instant.
 *
 * @param stored The subscription the tables hold.
 * @returns The service.
 */
function serviceOver(stored: Partial<Subscription>): SubscriptionService {
	const subscriptions = {
		find: jest.fn(async (options: { where: Partial<Subscription> }) => {
			if (options.where.status === stored.status) {
				return [stored];
			}

			return [];
		}),
		findOne: jest.fn(async () => stored)
	};
	const billings = { findInvoicedFor: jest.fn(async () => []) };
	const service = new SubscriptionService(
		subscriptions as never,
		{} as never,
		{} as never,
		{} as never,
		billings as never,
		{} as never,
		{} as never,
		{} as never
	);

	jest.spyOn(service, 'recoverAbandonedChanges').mockResolvedValue(undefined);

	return service;
}

/**
 * @param service The subscription service.
 * @returns The resolver over it.
 */
function resolverOver(service: SubscriptionService): SubscriptionResolver {
	return new SubscriptionResolver(service, {} as never, {} as never, {} as never);
}

describe('sentInstantOf', () => {
	it.each(SENT_FORMS)('reads %s as the instant it names', (_form, sent) => {
		expect(sentInstantOf(sent)).toEqual(NOVEMBER_26);
	});

	it('reads a Date as the same instant', () => {
		expect(sentInstantOf(NOVEMBER_26)).toEqual(NOVEMBER_26);
	});

	it('leaves an instant that was not sent out', () => {
		expect(sentInstantOf(undefined)).toBeUndefined();
		expect(sentInstantOf(null)).toBeUndefined();
	});
});

describe('withSentInstants', () => {
	it.each(SENT_FORMS)('reads a named member sent as %s, and keeps the others as sent', (_form, sent) => {
		const input = { asOf: sent, limit: 25 };

		expect(withSentInstants(input, ['asOf'])).toEqual({ asOf: NOVEMBER_26, limit: 25 });
		expect(input.asOf).toBe(sent);
	});

	it('keeps a member sent as null, and adds none that was left out', () => {
		expect(withSentInstants({ asOf: null }, ['asOf'])).toEqual({ asOf: null });
		expect(withSentInstants<{ asOf?: string; limit: number }, 'asOf'>({ limit: 25 }, ['asOf'])).toStrictEqual({
			limit: 25
		});
	});
});

describe('runSubscriptionBilling, the pass it has always run', () => {
	it.each(SENT_FORMS)('bills a due subscription as of an instant sent as %s', async (_form, sent) => {
		const service = serviceOver({
			id: SUBSCRIPTION,
			status: SubscriptionStatus.ACTIVE,
			nextBillingAt: NOVEMBER_1,
			currency: 'USD'
		});
		const billCycle = jest.spyOn(service, 'billCycle').mockResolvedValue(BILLED);

		const payload = await resolverOver(service).runSubscriptionBilling({ asOf: sent as never });

		expect(payload).toMatchObject({ examined: 1, billed: 1, failed: 0, skipped: 0, userErrors: [] });
		expect(billCycle).toHaveBeenCalledWith(SUBSCRIPTION, { asOf: NOVEMBER_26 });
	});

	it('runs as of now when no instant is sent', async () => {
		const service = serviceOver({
			id: SUBSCRIPTION,
			status: SubscriptionStatus.ACTIVE,
			nextBillingAt: NOVEMBER_1,
			currency: 'USD'
		});
		const billCycle = jest.spyOn(service, 'billCycle').mockResolvedValue(BILLED);
		const before = Date.now();

		await resolverOver(service).runSubscriptionBilling({ asOf: null as never });

		const billedAsOf = billCycle.mock.calls[0][1]?.asOf as Date;

		expect(billedAsOf).toBeInstanceOf(Date);
		expect(billedAsOf.getTime()).toBeGreaterThanOrEqual(before);
	});
});

describe('billSubscription', () => {
	it.each(SENT_FORMS)(
		'ends a subscription whose paid period ran out, as of an instant sent as %s',
		async (_form, sent) => {
			const service = serviceOver({
				id: SUBSCRIPTION,
				status: SubscriptionStatus.ACTIVE,
				currentPeriodEnd: NOVEMBER_1,
				nextBillingAt: NOVEMBER_1,
				cancelReason: 'Acme moves to the yearly plan.',
				metadata: { cancelAtPeriodEnd: true },
				currency: 'USD'
			});
			const cancel = jest.spyOn(service, 'cancel').mockResolvedValue({
				id: SUBSCRIPTION,
				status: SubscriptionStatus.CANCELED,
				currency: 'USD'
			} as Subscription);

			const payload = await resolverOver(service).billSubscription(
				SUBSCRIPTION,
				{ asOf: sent },
				ANY_VERSION_CONTEXT
			);

			expect(payload).toMatchObject({
				subscriptionId: SUBSCRIPTION,
				status: SubscriptionBillingStatus.PENDING,
				message: 'The subscription was cancelled at the end of the period it had already paid for.',
				userErrors: []
			});
			expect(cancel).toHaveBeenCalledWith(
				SUBSCRIPTION,
				{ reason: 'Acme moves to the yearly plan.', immediate: true },
				expect.anything()
			);
		}
	);

	it('bills as of now when no instant is sent, leaving a pause that runs past now in place', async () => {
		const service = serviceOver({
			id: SUBSCRIPTION,
			status: SubscriptionStatus.PAUSED,
			pausedUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
			currency: 'USD'
		});

		const payload = await resolverOver(service).billSubscription(SUBSCRIPTION, undefined, ANY_VERSION_CONTEXT);

		expect(payload).toMatchObject({
			status: SubscriptionBillingStatus.PENDING,
			message: 'The subscription is paused, so the period is not consumed and nothing is billed.',
			userErrors: []
		});
	});
});

describe('pauseSubscription', () => {
	/** @returns The resolver over a stubbed subscription service. */
	function pauseResolver() {
		const service = { pause: jest.fn(async () => ({ id: SUBSCRIPTION, status: SubscriptionStatus.PAUSED })) };

		return { service, resolver: new SubscriptionResolver(service as never, {} as never, {} as never, {} as never) };
	}

	it.each(SENT_FORMS)('pauses until an instant sent as %s', async (_form, sent) => {
		const { service, resolver } = pauseResolver();

		await resolver.pauseSubscription(SUBSCRIPTION, { until: sent, reason: 'Marie is away.' }, ANY_VERSION_CONTEXT);

		expect(service.pause).toHaveBeenCalledWith(
			SUBSCRIPTION,
			{ until: NOVEMBER_26, reason: 'Marie is away.' },
			ANY_VERSION
		);
	});

	it('pauses until a resume when no instant is sent', async () => {
		const { service, resolver } = pauseResolver();

		await resolver.pauseSubscription(SUBSCRIPTION, { until: null }, ANY_VERSION_CONTEXT);
		await resolver.pauseSubscription(SUBSCRIPTION, undefined, ANY_VERSION_CONTEXT);

		expect(service.pause.mock.calls).toEqual([
			[SUBSCRIPTION, { until: undefined, reason: undefined }, ANY_VERSION],
			[SUBSCRIPTION, { until: undefined, reason: undefined }, ANY_VERSION]
		]);
	});
});

describe('createSubscriptionBilling', () => {
	afterEach(() => jest.restoreAllMocks());

	/**
	 * The resolver over the real cycle ledger, whose table holds no cycle yet and whose platform insert answers the row.
	 *
	 * @returns The resolver and the platform insert.
	 */
	function cycleResolver() {
		const cycles = { findOne: jest.fn(async () => null) };
		const ledger = new SubscriptionBillingService(cycles as never, {} as never);
		const insert = jest
			.spyOn(TenantAwareCrudService.prototype, 'create')
			.mockImplementation(async (row) => ({ id: BILLING, ...row }) as never);

		return { resolver: new SubscriptionBillingResolver(ledger), insert };
	}

	it.each(SENT_FORMS)('opens a cycle whose period is sent as %s', async (_form, sent) => {
		const { resolver, insert } = cycleResolver();

		const payload = await resolver.createSubscriptionBilling({
			subscriptionId: SUBSCRIPTION,
			periodStart: sent,
			periodEnd: DECEMBER_26.toISOString(),
			amount: '120.000000',
			currency: 'USD',
			dueAt: sent
		});

		expect(payload.userErrors).toEqual([]);
		expect(insert).toHaveBeenCalledWith(
			expect.objectContaining({ periodStart: NOVEMBER_26, periodEnd: DECEMBER_26, dueAt: NOVEMBER_26 })
		);
	});

	it('still refuses a period that ends before it starts', async () => {
		const { resolver, insert } = cycleResolver();

		const payload = await resolver.createSubscriptionBilling({
			subscriptionId: SUBSCRIPTION,
			periodStart: DECEMBER_26.toISOString(),
			periodEnd: NOVEMBER_26.toISOString(),
			amount: '120.000000',
			currency: 'USD'
		});

		expect(payload.userErrors.map((error) => error.code)).toEqual(['SUBSCRIPTION_BILLING_PERIOD_INVALID']);
		expect(insert).not.toHaveBeenCalled();
	});
});

describe('updateSubscriptionBilling', () => {
	/** @returns The resolver over a stubbed cycle ledger. */
	function correctionResolver() {
		const ledger = {
			update: jest.fn(async () => ({ affected: 1 })),
			findOneScoped: jest.fn(async () => ({ id: BILLING }))
		};

		return { ledger, resolver: new SubscriptionBillingResolver(ledger as never) };
	}

	it.each(SENT_FORMS)('moves a cycle’s due date to an instant sent as %s', async (_form, sent) => {
		const { ledger, resolver } = correctionResolver();

		await resolver.updateSubscriptionBilling(BILLING, { amount: '90.000000', dueAt: sent });

		expect(ledger.update).toHaveBeenCalledWith(BILLING, { amount: '90.000000', dueAt: NOVEMBER_26 });
	});

	it('hands a due date sent as null, and a correction without one, on as they were sent', async () => {
		const { ledger, resolver } = correctionResolver();

		await resolver.updateSubscriptionBilling(BILLING, { dueAt: null });
		await resolver.updateSubscriptionBilling(BILLING, { amount: '90.000000' });

		expect(ledger.update.mock.calls).toEqual([
			[BILLING, { dueAt: null }],
			[BILLING, { amount: '90.000000' }]
		]);
	});
});

describe('paySubscriptionBilling', () => {
	/** @returns The resolver over a stubbed subscription service. */
	function paymentResolver() {
		const service = { payCycle: jest.fn(async () => ({ id: BILLING, status: SubscriptionBillingStatus.PAID })) };

		return { service, resolver: new SubscriptionBillingResolver({} as never, service as never) };
	}

	it.each(SENT_FORMS)('records a payment settled at an instant sent as %s', async (_form, sent) => {
		const { service, resolver } = paymentResolver();

		await resolver.paySubscriptionBilling(BILLING, { paidAt: sent });

		expect(service.payCycle).toHaveBeenCalledWith(BILLING, { paidAt: NOVEMBER_26 });
	});

	it('records a payment settled now when no instant is sent', async () => {
		const { service, resolver } = paymentResolver();

		await resolver.paySubscriptionBilling(BILLING, { note: 'Bank transfer from Acme.' });
		await resolver.paySubscriptionBilling(BILLING, undefined);

		expect(service.payCycle.mock.calls).toEqual([
			[BILLING, { paidAt: undefined }],
			[BILLING, { paidAt: undefined }]
		]);
	});
});
