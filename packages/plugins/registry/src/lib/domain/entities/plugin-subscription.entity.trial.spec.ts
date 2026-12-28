// The entity only needs its base class and no-op column decorators, not the core's entity graph.
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	return new Proxy({ TenantOrganizationBaseEntity: class {} } as any, {
		get: (target, key: string) => (key === '__esModule' ? false : key in target ? target[key] : decorator)
	});
});
jest.mock('./plugin.entity', () => ({ Plugin: class Plugin {} }));
jest.mock('./plugin-tenant.entity', () => ({ PluginTenant: class PluginTenant {} }));
jest.mock('./plugin-billing.entity', () => ({ PluginBilling: class PluginBilling {} }));
jest.mock('./plugin-subscription-plan.entity', () => ({ PluginSubscriptionPlan: class PluginSubscriptionPlan {} }));

import { PluginScope, PluginSubscriptionStatus } from '@gauzy/contracts';
import { PluginSubscriptionSubscriber } from '../../infrastructure/subscribers/plugin-subscription.subscriber';
import { PluginSubscription } from './plugin-subscription.entity';

const DAY = 24 * 60 * 60 * 1000;

/** A 7 day trial, as a purchase creates it, that ends in the given number of days. */
function trialEndingIn(days: number): PluginSubscription {
	const trial = PluginSubscription.createTrialSubscription(
		'plugin-1',
		'plugin-tenant-1',
		'tenant-1',
		'plan-1',
		7,
		PluginScope.USER,
		'user-1'
	);
	trial.id = 'subscription-1';
	trial.trialEndDate = new Date(Date.now() + days * DAY);
	return trial;
}

describe('the end of a trial subscription', () => {
	it('is active until its trial end date', () => {
		expect(trialEndingIn(1)).toMatchObject({ isSubscriptionActive: true, isExpired: false });
	});

	// A trial has no `endDate`, the only date that used to be read: it never ended.
	it('expires at its trial end date, without an end date', () => {
		const trial = trialEndingIn(-1);

		expect(trial.endDate).toBeUndefined();
		expect(trial).toMatchObject({ isSubscriptionActive: false, isExpired: true });
	});

	it('leaves a subscription that was activated after its trial alone', () => {
		const activated = Object.assign(trialEndingIn(-1), { status: PluginSubscriptionStatus.ACTIVE });

		expect(activated).toMatchObject({ isSubscriptionActive: true, isExpired: false });
	});

	it('is read as expired from the store', async () => {
		const subscriber = new PluginSubscriptionSubscriber({ subscribers: [] } as any);
		const ended = trialEndingIn(-1);
		const running = trialEndingIn(1);

		await subscriber.afterLoad(ended);
		await subscriber.afterLoad(running);

		expect(ended).toMatchObject({ status: PluginSubscriptionStatus.EXPIRED, isExpired: true });
		expect(running.status).toBe(PluginSubscriptionStatus.TRIAL);
	});
});
