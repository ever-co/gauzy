/**
 * `@gauzy/core` boots the whole application graph from its barrel; the rules read only the money layer from it, which
 * is the platform's real one here.
 */
jest.mock('@gauzy/core', () => ({
	Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
	...jest.requireActual('@gauzy/core/src/lib/money/decimal')
}));

import { BadRequestException } from '@nestjs/common';
import {
	SubscriptionBillingRunDecision,
	SubscriptionBillingRunMode,
	SubscriptionBillingStatus,
	SubscriptionStatus
} from '../subscription.types';
import {
	assertBillingRunNamedList,
	assertBillingRunPreviewOnly,
	billingRunInstantOf,
	billingRunKeyOf,
	billingRunLimitOf,
	billingRunModeOf,
	billingRunRefusalOf,
	billingRunResultOf,
	billingRunTallyOf,
	billingRunTotalsOf,
	cycleBillingDate,
	failedBillingOutcomeOf,
	matchesRunFilters,
	namedSubscriptionsOf,
	subscriptionDueAt
} from './subscription-billing-run.rules';

const SUBSCRIPTION = '00000000-0000-4000-8000-000000000101';
const OTHER = '00000000-0000-4000-8000-000000000102';
const BILLING = '00000000-0000-4000-8000-000000000201';

const NOVEMBER_25 = new Date('2026-11-25T00:00:00.000Z');
const NOVEMBER_26 = new Date('2026-11-26T00:00:00.000Z');
const DECEMBER_1 = new Date('2026-12-01T00:00:00.000Z');

describe('billingRunInstantOf', () => {
	const now = new Date('2026-11-26T10:00:00.000Z');

	it('bills as of now when the caller states no instant', () => {
		expect(billingRunInstantOf(undefined, now)).toBe(now);
	});

	it('bills as of an instant that has come', () => {
		expect(billingRunInstantOf(NOVEMBER_25, now)).toBe(NOVEMBER_25);
		expect(billingRunInstantOf(now, now)).toBe(now);
	});

	it('refuses a future date', () => {
		const tomorrow = new Date('2026-11-27T00:00:00.000Z');

		expect(() => billingRunInstantOf(tomorrow, now)).toThrow(BadRequestException);
		expect(() => billingRunInstantOf(tomorrow, now)).toThrow(/^SUBSCRIPTION_BILLING_RUN_FUTURE_DATE:/);
	});
});

describe('cycleBillingDate and billingRunRefusalOf (FR-59)', () => {
	it('bills a cycle of the period starting December 1 five days in advance on November 26', () => {
		const billingDate = cycleBillingDate(DECEMBER_1, 5);

		expect(billingDate).toEqual(NOVEMBER_26);
		expect(billingRunRefusalOf({ billingDate }, NOVEMBER_26)).toBeNull();
	});

	it('refuses that cycle in a run on November 25, naming its billing date', () => {
		const refusal = billingRunRefusalOf({ billingDate: cycleBillingDate(DECEMBER_1, 5) }, NOVEMBER_25);

		expect(refusal?.reason).toBe('SUBSCRIPTION_NOT_DUE');
		expect(refusal?.message).toContain(NOVEMBER_26.toISOString());
	});

	it('dates a cycle billed at its period start on that start', () => {
		expect(cycleBillingDate(DECEMBER_1)).toEqual(DECEMBER_1);
		expect(billingRunRefusalOf({ billingDate: DECEMBER_1 }, NOVEMBER_26)?.reason).toBe('SUBSCRIPTION_NOT_DUE');
	});

	it('refuses a subscription starting in the future, before its billing date is read', () => {
		const refusal = billingRunRefusalOf({ startsAt: DECEMBER_1, billingDate: NOVEMBER_25 }, NOVEMBER_26);

		expect(refusal?.reason).toBe('SUBSCRIPTION_NOT_STARTED');
		expect(refusal?.message).toContain(DECEMBER_1.toISOString());
	});

	it('processes a subscription that started and a cycle that is due', () => {
		expect(billingRunRefusalOf({ startsAt: NOVEMBER_25, billingDate: NOVEMBER_26 }, NOVEMBER_26)).toBeNull();
		expect(billingRunRefusalOf({ startsAt: null, billingDate: null }, NOVEMBER_26)).toBeNull();
	});
});

describe('subscriptionDueAt', () => {
	it('takes an active or trialing subscription at its next billing instant', () => {
		expect(subscriptionDueAt({ status: SubscriptionStatus.ACTIVE, nextBillingAt: DECEMBER_1 })).toEqual(DECEMBER_1);
		expect(subscriptionDueAt({ status: SubscriptionStatus.PENDING, nextBillingAt: NOVEMBER_26 })).toEqual(NOVEMBER_26);
	});

	it('takes a paused subscription when its pause runs out, and an indefinite pause never', () => {
		expect(
			subscriptionDueAt({ status: SubscriptionStatus.PAUSED, nextBillingAt: NOVEMBER_25, pausedUntil: DECEMBER_1 })
		).toEqual(DECEMBER_1);
		expect(
			subscriptionDueAt({ status: SubscriptionStatus.PAUSED, nextBillingAt: NOVEMBER_25, pausedUntil: null })
		).toBeNull();
	});

	it('reads an instant stored as a string as that instant', () => {
		const stored = DECEMBER_1.toISOString() as unknown as Date;

		expect(subscriptionDueAt({ status: SubscriptionStatus.ACTIVE, nextBillingAt: stored })).toEqual(DECEMBER_1);
	});
});

describe('billingRunTotalsOf', () => {
	it('sums the billed lines per currency, exactly, and leaves the others out', () => {
		const totals = billingRunTotalsOf([
			{ subscriptionId: SUBSCRIPTION, decision: SubscriptionBillingRunDecision.BILL, amount: '10.10', currency: 'USD' },
			{ subscriptionId: OTHER, decision: SubscriptionBillingRunDecision.BILL, amount: '0.20', currency: 'USD' },
			{ subscriptionId: OTHER, decision: SubscriptionBillingRunDecision.BILL, amount: '5', currency: 'EUR' },
			{ subscriptionId: OTHER, decision: SubscriptionBillingRunDecision.HOLD, amount: '99', currency: 'USD' }
		]);

		expect(totals).toEqual([
			{ currency: 'USD', amount: '10.300000', cycles: 2 },
			{ currency: 'EUR', amount: '5.000000', cycles: 1 }
		]);
	});
});

describe('billingRunTallyOf', () => {
	it('counts a paid or invoiced cycle as billed', () => {
		for (const status of [SubscriptionBillingStatus.PAID, SubscriptionBillingStatus.INVOICED]) {
			expect(billingRunTallyOf({ subscriptionId: SUBSCRIPTION, billingId: BILLING, status, replayed: false })).toBe(
				'billed'
			);
		}
	});

	it('counts a failed cycle with a row as failed', () => {
		expect(
			billingRunTallyOf({
				subscriptionId: SUBSCRIPTION,
				billingId: BILLING,
				status: SubscriptionBillingStatus.FAILED,
				replayed: false
			})
		).toBe('failed');
	});

	it('counts a replay, and a cycle that wrote no row, as skipped', () => {
		expect(
			billingRunTallyOf({
				subscriptionId: SUBSCRIPTION,
				billingId: BILLING,
				status: SubscriptionBillingStatus.PAID,
				replayed: true
			})
		).toBe('skipped');
		expect(
			billingRunTallyOf({ subscriptionId: SUBSCRIPTION, status: SubscriptionBillingStatus.FAILED, replayed: false })
		).toBe('skipped');
	});
});

describe('failedBillingOutcomeOf', () => {
	it('carries the code the refusal starts with', () => {
		const outcome = failedBillingOutcomeOf(
			SUBSCRIPTION,
			new Error('SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines.')
		);

		expect(outcome).toEqual({
			subscriptionId: SUBSCRIPTION,
			status: SubscriptionBillingStatus.FAILED,
			replayed: false,
			errorCode: 'SUBSCRIPTION_ITEMS_REQUIRED',
			message: 'SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines.'
		});
	});

	it('names a refusal without a code SUBSCRIPTION_BILL_FAILED', () => {
		expect(failedBillingOutcomeOf(SUBSCRIPTION, new Error('connection reset')).errorCode).toBe('SUBSCRIPTION_BILL_FAILED');
	});

	it('reports a thrown value that is not an error instead of throwing again', () => {
		expect(failedBillingOutcomeOf(SUBSCRIPTION, null)).toMatchObject({
			errorCode: 'SUBSCRIPTION_BILL_FAILED',
			message: 'null'
		});
		expect(failedBillingOutcomeOf(SUBSCRIPTION, undefined).errorCode).toBe('SUBSCRIPTION_BILL_FAILED');
		expect(failedBillingOutcomeOf(SUBSCRIPTION, 'CARD_DECLINED: the card was declined.')).toMatchObject({
			errorCode: 'CARD_DECLINED',
			message: 'CARD_DECLINED: the card was declined.'
		});
		expect(failedBillingOutcomeOf(SUBSCRIPTION, { message: 'CARD_EXPIRED: the card expired.' }).errorCode).toBe(
			'CARD_EXPIRED'
		);
	});
});

describe('billingRunLimitOf', () => {
	it('takes 200 when the caller states nothing, and at least one whole subscription otherwise', () => {
		expect(billingRunLimitOf()).toBe(200);
		expect(billingRunLimitOf(50)).toBe(50);
		expect(billingRunLimitOf(2.9)).toBe(2);
		expect(billingRunLimitOf(0)).toBe(1);
		expect(billingRunLimitOf(-5)).toBe(1);
	});
});

describe('namedSubscriptionsOf and matchesRunFilters', () => {
	it('names the single subscription and the list, each once, and nothing when the run scans', () => {
		expect(namedSubscriptionsOf({ subscriptionId: SUBSCRIPTION, subscriptionIds: [OTHER, SUBSCRIPTION] })).toEqual([
			SUBSCRIPTION,
			OTHER
		]);
		expect(namedSubscriptionsOf({ subscriptionIds: [OTHER] })).toEqual([OTHER]);
		expect(namedSubscriptionsOf({})).toEqual([]);
	});

	it('keeps a subscription on the stated plan and of the stated customer, and any when none is stated', () => {
		const subscription = { planId: 'plan-1', customerId: 'customer-1' };

		expect(matchesRunFilters(subscription, {})).toBe(true);
		expect(matchesRunFilters(subscription, { planId: 'plan-1', customerId: 'customer-1' })).toBe(true);
		expect(matchesRunFilters(subscription, { planId: 'plan-2' })).toBe(false);
		expect(matchesRunFilters(subscription, { customerId: 'customer-2' })).toBe(false);
	});
});

describe('billingRunResultOf', () => {
	const refused = {
		subscriptionId: OTHER,
		decision: SubscriptionBillingRunDecision.REFUSE,
		reason: 'SUBSCRIPTION_NOT_DUE'
	};
	const held = { subscriptionId: OTHER, decision: SubscriptionBillingRunDecision.HOLD, reason: 'SUBSCRIPTION_INVOICE_OPEN' };

	it('counts every subscription examined once, and lists each failure with its reason', () => {
		const result = billingRunResultOf('2026-11-26T00:00:00.000Z', { held: [held], refusals: [refused] }, [
			{ subscriptionId: SUBSCRIPTION, billingId: BILLING, status: SubscriptionBillingStatus.PAID, replayed: false },
			{
				subscriptionId: OTHER,
				billingId: BILLING,
				status: SubscriptionBillingStatus.FAILED,
				replayed: false,
				errorCode: 'card_declined',
				message: 'The card was declined.'
			},
			failedBillingOutcomeOf(OTHER, new Error('SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines.')),
			{ subscriptionId: OTHER, billingId: BILLING, status: SubscriptionBillingStatus.FAILED, replayed: true }
		]);

		expect(result).toEqual({
			asOf: '2026-11-26T00:00:00.000Z',
			examined: 6,
			billed: 1,
			failed: 2,
			skipped: 1,
			held: 1,
			refused: 1,
			failures: [
				{ subscriptionId: OTHER, billingId: BILLING, errorCode: 'card_declined', message: 'The card was declined.' },
				{
					subscriptionId: OTHER,
					billingId: undefined,
					errorCode: 'SUBSCRIPTION_ITEMS_REQUIRED',
					message: 'SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines.'
				}
			],
			refusals: [refused]
		});
	});

	it('holds a failed charge the pass left for the dunning schedule’s next attempt, as the preview holds it', () => {
		const waiting = {
			subscriptionId: SUBSCRIPTION,
			billingId: BILLING,
			status: SubscriptionBillingStatus.FAILED,
			replayed: true,
			nextRetryAt: DECEMBER_1
		};
		const replay = { ...waiting, subscriptionId: OTHER, nextRetryAt: NOVEMBER_25 };

		const result = billingRunResultOf(NOVEMBER_26.toISOString(), { held: [held], refusals: [] }, [waiting, replay]);

		expect(result).toMatchObject({ examined: 3, billed: 0, failed: 0, skipped: 1, held: 2, failures: [] });
		// Today's pass counts it as it always has.
		expect(billingRunTallyOf(waiting)).toBe('skipped');
	});
});

describe('billingRunKeyOf', () => {
	it('takes the caller’s key trimmed, and none when the caller sent none', () => {
		expect(billingRunKeyOf('  acme-november-run  ')).toBe('acme-november-run');
		expect(billingRunKeyOf(undefined)).toBeUndefined();
		expect(billingRunKeyOf('   ')).toBeUndefined();
		expect(billingRunKeyOf(['acme-november-run', 'again'])).toBeUndefined();
	});

	it('refuses a key too short or too long to be found again', () => {
		expect(() => billingRunKeyOf('short')).toThrow(/^SUBSCRIPTION_BILLING_RUN_KEY_INVALID:/);
		expect(() => billingRunKeyOf('k'.repeat(256))).toThrow(BadRequestException);
		expect(billingRunKeyOf('k'.repeat(255))).toHaveLength(255);
	});
});

describe('billingRunModeOf', () => {
	it('runs the pass the route has always run for the body it has always taken', () => {
		expect(billingRunModeOf({})).toBe(SubscriptionBillingRunMode.PASS);
		expect(billingRunModeOf({ asOf: NOVEMBER_26, limit: 25, subscriptionId: SUBSCRIPTION })).toBe(
			SubscriptionBillingRunMode.PASS
		);
		expect(billingRunModeOf({ subscriptionIds: [], preview: false, async: false })).toBe(SubscriptionBillingRunMode.PASS);
	});

	it('records the run when it is narrowed to a list, a plan or a customer', () => {
		expect(billingRunModeOf({ subscriptionIds: [SUBSCRIPTION, OTHER] })).toBe(SubscriptionBillingRunMode.RUN);
		expect(billingRunModeOf({ planId: OTHER })).toBe(SubscriptionBillingRunMode.RUN);
		expect(billingRunModeOf({ customerId: OTHER, limit: 25 })).toBe(SubscriptionBillingRunMode.RUN);
	});

	it('previews or starts the run when the caller asks for it', () => {
		expect(billingRunModeOf({ preview: true })).toBe(SubscriptionBillingRunMode.PREVIEW);
		expect(billingRunModeOf({ preview: true, planId: OTHER })).toBe(SubscriptionBillingRunMode.PREVIEW);
		expect(billingRunModeOf({ async: true })).toBe(SubscriptionBillingRunMode.START);
		expect(billingRunModeOf({ async: true, subscriptionId: SUBSCRIPTION })).toBe(SubscriptionBillingRunMode.START);
	});

	it('refuses a preview asked to answer with an operation', () => {
		expect(() => billingRunModeOf({ preview: true, async: true })).toThrow(/^SUBSCRIPTION_BILLING_RUN_PREVIEW_ASYNC:/);
		expect(() => billingRunModeOf({ preview: true, async: true })).toThrow(BadRequestException);
	});
});

describe('assertBillingRunNamedList', () => {
	it('takes no list, and a list of 1 to 200 subscriptions', () => {
		expect(() => assertBillingRunNamedList(undefined)).not.toThrow();
		expect(() => assertBillingRunNamedList(null)).not.toThrow();
		expect(() => assertBillingRunNamedList([SUBSCRIPTION])).not.toThrow();
		expect(() => assertBillingRunNamedList(Array.from({ length: 200 }, () => SUBSCRIPTION))).not.toThrow();
	});

	it('refuses an empty list, which would bill every due subscription, and one over 200', () => {
		expect(() => assertBillingRunNamedList([])).toThrow(/^SUBSCRIPTION_BILLING_RUN_NAMED_INVALID:/);
		expect(() => assertBillingRunNamedList(Array.from({ length: 201 }, () => SUBSCRIPTION))).toThrow(
			BadRequestException
		);
	});
});

describe('assertBillingRunPreviewOnly', () => {
	it('takes a selection, with or without preview: true', () => {
		expect(() => assertBillingRunPreviewOnly({})).not.toThrow();
		expect(() => assertBillingRunPreviewOnly({ preview: true })).not.toThrow();
		expect(() => assertBillingRunPreviewOnly({ preview: undefined, async: false })).not.toThrow();
	});

	it('refuses a body that asks for a run, which the route that only previews never starts', () => {
		expect(() => assertBillingRunPreviewOnly({ preview: false })).toThrow(/^SUBSCRIPTION_BILLING_RUN_PREVIEW_ONLY:/);
		expect(() => assertBillingRunPreviewOnly({ preview: false })).toThrow(BadRequestException);
	});

	it('refuses a body that asks for an operation, with the code the run route refuses a preview with async with', () => {
		expect(() => assertBillingRunPreviewOnly({ async: true })).toThrow(/^SUBSCRIPTION_BILLING_RUN_PREVIEW_ASYNC:/);
		expect(() => assertBillingRunPreviewOnly({ preview: true, async: true })).toThrow(BadRequestException);
		expect(() => assertBillingRunPreviewOnly({ preview: false, async: true })).toThrow(
			/^SUBSCRIPTION_BILLING_RUN_PREVIEW_ASYNC:/
		);
	});
});
