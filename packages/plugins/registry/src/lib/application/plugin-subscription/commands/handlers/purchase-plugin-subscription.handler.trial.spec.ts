// The entity and the services drag in the core's entity graph; the handler only needs the ones it is handed.
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	return new Proxy({ TenantOrganizationBaseEntity: class {} } as any, {
		get: (target, key: string) => (key === '__esModule' ? false : key in target ? target[key] : decorator)
	});
});
jest.mock('../../../../domain', () => ({
	PluginSubscriptionPlanService: class {},
	PluginSubscriptionService: class {},
	PluginTenantService: class {}
}));
jest.mock('../../../../domain/entities', () =>
	jest.requireActual('../../../../domain/entities/plugin-subscription.entity')
);
jest.mock('../../../../domain/entities/plugin.entity', () => ({ Plugin: class {} }));
jest.mock('../../../../domain/entities/plugin-tenant.entity', () => ({ PluginTenant: class {} }));
jest.mock('../../../../domain/entities/plugin-billing.entity', () => ({ PluginBilling: class {} }));
jest.mock('../../../../domain/entities/plugin-subscription-plan.entity', () => ({ PluginSubscriptionPlan: class {} }));

import { PluginBillingPeriod, PluginScope, PluginSubscriptionStatus } from '@gauzy/contracts';
import { PurchasePluginSubscriptionCommandHandler } from './purchase-plugin-subscription.handler';

const PLAN = {
	pluginId: 'plugin-1',
	isFree: false,
	hasTrial: true,
	trialDays: 7,
	billingPeriod: PluginBillingPeriod.MONTHLY
};

function buyPlan(existing?: object) {
	const handler = new PurchasePluginSubscriptionCommandHandler(
		{
			findOneOrFailByWhereOptions: async () => ({ success: !!existing, record: existing }),
			save: async (subscription: unknown) => subscription
		} as any,
		{ findOrCreate: async () => 'plugin-tenant-1' } as any,
		{ findOneOrFailByIdString: async () => ({ success: true, record: PLAN }) } as any,
		{ execute: async () => undefined } as any
	);
	return handler.execute({
		purchaseDto: { pluginId: 'plugin-1', planId: 'plan-1', scope: PluginScope.USER, autoRenew: true },
		tenantId: 'tenant-1',
		organizationId: 'organization-1',
		userId: 'user-1'
	} as any);
}

describe('buying a plan with a trial', () => {
	it('starts the trial on the first purchase', async () => {
		await expect(buyPlan()).resolves.toMatchObject({ status: PluginSubscriptionStatus.TRIAL });
	});

	it.each([PluginSubscriptionStatus.EXPIRED, PluginSubscriptionStatus.CANCELLED])(
		'buys the plan, without a second trial, after a trial that is %s',
		async (status) => {
			const trialEndDate = new Date('2026-01-08T00:00:00Z');

			await expect(buyPlan({ id: 'subscription-1', status, trialEndDate })).resolves.toMatchObject({
				status: PluginSubscriptionStatus.PENDING,
				trialEndDate
			});
		}
	);
});
