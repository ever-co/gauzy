// The entity and the services drag in the core's entity graph; only the base class, the caller and no-op decorators
// are needed.
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	return new Proxy(
		{ TenantOrganizationBaseEntity: class {}, RequestContext: { currentUserId: () => 'publisher-1' } } as any,
		{ get: (target, key: string) => (key === '__esModule' ? false : key in target ? target[key] : decorator) }
	);
});
jest.mock('../../../../domain', () => ({ PluginService: class {}, PluginSubscriptionService: class {} }));
jest.mock('../../../../domain/entities', () => ({}));
jest.mock('../../../../domain/entities/plugin.entity', () => ({ Plugin: class {} }));
jest.mock('../../../../domain/entities/plugin-tenant.entity', () => ({ PluginTenant: class {} }));
jest.mock('../../../../domain/entities/plugin-billing.entity', () => ({ PluginBilling: class {} }));
jest.mock('../../../../domain/entities/plugin-subscription-plan.entity', () => ({ PluginSubscriptionPlan: class {} }));
jest.mock('./subscription-write-access', () => ({
	resolveSubscriptionWriteAccess: async () => ({ publisher: true, subscriber: true })
}));

import { PluginScope, PluginSubscriptionStatus } from '@gauzy/contracts';
import { PluginSubscription } from '../../../../domain/entities/plugin-subscription.entity';
import { RenewPluginSubscriptionCommandHandler } from './renew-plugin-subscription.handler';

const endDate = new Date('2026-06-01T00:00:00Z');

const subscription = (fields: Partial<PluginSubscription>) =>
	Object.assign(new PluginSubscription(), { status: PluginSubscriptionStatus.ACTIVE, endDate, ...fields });

/** A child as an assignment creates it: it never renews on its own. */
const child = (status = PluginSubscriptionStatus.ACTIVE) =>
	subscription({ parentId: 'parent-1', scope: PluginScope.USER, autoRenew: false, status });

async function renewParentOf(children: PluginSubscription[]) {
	const parent = subscription({
		id: 'parent-1',
		scope: PluginScope.ORGANIZATION,
		autoRenew: true,
		plan: { billingPeriod: 'monthly' } as any,
		children
	});
	const handler = new RenewPluginSubscriptionCommandHandler(
		{ findOneByIdString: async () => parent, save: async (saved: unknown) => saved } as any,
		{} as any
	);
	return handler.execute({ id: 'parent-1', pluginId: 'plugin-1' } as any);
}

describe('RenewPluginSubscriptionCommandHandler', () => {
	// `renew()` refuses a child, whose autoRenew is false, and that failed the renewal of the parent.
	it('renews a subscription with the users it is assigned to', async () => {
		const active = child();
		const expired = child(PluginSubscriptionStatus.EXPIRED);

		const renewed = await renewParentOf([active, expired]);

		expect(renewed.endDate.getTime()).toBeGreaterThan(endDate.getTime());
		for (const assigned of [active, expired]) {
			expect(assigned).toMatchObject({ status: PluginSubscriptionStatus.ACTIVE, endDate: renewed.endDate });
		}
		expect(renewed.metadata.renewedChildCount).toBe(2);
	});

	it('does not give the access back to a user it was revoked from', async () => {
		const revoked = child(PluginSubscriptionStatus.CANCELLED);

		const renewed = await renewParentOf([revoked]);

		expect(revoked).toMatchObject({ status: PluginSubscriptionStatus.CANCELLED, endDate });
		expect(renewed.metadata.renewedChildCount).toBe(0);
	});
});
