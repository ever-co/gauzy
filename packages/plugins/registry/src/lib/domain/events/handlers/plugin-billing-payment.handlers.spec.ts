jest.mock('../../services/plugin-subscription.service', () => ({ PluginSubscriptionService: class {} }));

import { PluginSubscriptionStatus } from '@gauzy/contracts';
import { PluginBillingFailedHandler } from './plugin-billing-failed.handler';
import { PluginBillingPaidHandler } from './plugin-billing-paid.handler';

const { ACTIVE, SUSPENDED } = PluginSubscriptionStatus;

function subscriptionIn(status: PluginSubscriptionStatus) {
	const stored: any = { id: 'subscription-1', status, metadata: { note: 'kept' } };
	const service = {
		findOneInAnyTenant: async () => ({ ...stored }),
		updateInAnyTenant: async (_id: string, changes: object) => void Object.assign(stored, changes)
	};
	const billing: any = { id: 'bill-1', subscriptionId: 'subscription-1', amount: 10 };
	return {
		stored,
		fail: () => new PluginBillingFailedHandler(service as any).handle({ billing, reason: 'card declined' }),
		pay: () => new PluginBillingPaidHandler(service as any).handle({ billing, paymentReference: 'wire-42' })
	};
}

describe('what a bill does to its subscription', () => {
	it('suspends it at the third failed payment, and a payment brings it back', async () => {
		const { stored, fail, pay } = subscriptionIn(ACTIVE);
		await fail();
		await fail();
		expect(stored.status).toBe(ACTIVE);
		await fail();
		expect(stored.status).toBe(SUSPENDED);

		await pay();

		expect(stored.status).toBe(ACTIVE);
		expect(stored.metadata).toMatchObject({
			note: 'kept',
			reactivatedBy: 'payment_success',
			lastPaymentReference: 'wire-42'
		});
		expect(stored.metadata.suspensionReason).toBeUndefined();
	});

	// The count was never reset, so one failure after a payment suspended the subscription again.
	it('counts the failures from zero after a payment', async () => {
		const { stored, fail, pay } = subscriptionIn(ACTIVE);
		await fail();
		await fail();
		await pay();
		await fail();

		expect(stored).toMatchObject({ status: ACTIVE, metadata: { paymentFailureCount: 1 } });
	});

	it('leaves a subscription its publisher suspended as it is', async () => {
		const { stored, pay } = subscriptionIn(SUSPENDED);

		await pay();

		expect(stored.status).toBe(SUSPENDED);
	});
});
