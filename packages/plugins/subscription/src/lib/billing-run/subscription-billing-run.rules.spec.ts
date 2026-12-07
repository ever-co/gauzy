import { SubscriptionBillingStatus } from '../subscription.types';
import { billingRunTallyOf, failedBillingOutcomeOf } from './subscription-billing-run.rules';

const SUBSCRIPTION = '00000000-0000-4000-8000-000000000101';
const BILLING = '00000000-0000-4000-8000-000000000201';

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
});
