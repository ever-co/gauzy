// The services and entities drag in the core's entity graph; the access rules only need the caller and no-op decorators.
const mockCaller = { userId: 'user-1', roleId: 'role-1' };
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	return new Proxy(
		{
			RequestContext: {
				currentUserId: () => mockCaller.userId,
				currentRoleId: () => mockCaller.roleId,
				currentTenantId: () => 'tenant-1',
				currentOrganizationId: () => 'organization-1'
			},
			MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
			TenantOrganizationBaseEntity: class {},
			isPostgres: () => false,
			isMySQL: () => false
		},
		{
			get: (target: any, key: string) => (key === '__esModule' ? false : key in target ? target[key] : decorator)
		}
	);
});
jest.mock('./plugin-tenant.service', () => ({ PluginTenantService: class PluginTenantService {} }));
jest.mock('./plugin-subscription.service', () => ({ PluginSubscriptionService: class PluginSubscriptionService {} }));
jest.mock('./plugin-subscription-plan.service', () => ({
	PluginSubscriptionPlanService: class PluginSubscriptionPlanService {}
}));
jest.mock('../entities/plugin.entity', () => ({ Plugin: class Plugin {} }));
jest.mock('../entities/plugin-billing.entity', () => ({ PluginBilling: class PluginBilling {} }));
jest.mock('../entities/plugin-setting.entity', () => ({ PluginSetting: class PluginSetting {} }));
jest.mock('../entities/plugin-subscription-plan.entity', () => ({
	PluginSubscriptionPlan: class PluginSubscriptionPlan {}
}));

import { PluginScope, PluginSubscriptionStatus } from '@gauzy/contracts';
import { PluginSubscription } from '../entities/plugin-subscription.entity';
import { PluginTenant } from '../entities/plugin-tenant.entity';
import { PluginSubscriptionAccessService } from './plugin-subscription-access.service';

const DAY = 24 * 60 * 60 * 1000;

/** The access service over one stored plugin tenant and the caller's own subscription (none: a free plugin). */
function accessTo(pluginTenant: PluginTenant, subscription?: Partial<PluginSubscription>) {
	const own = subscription && Object.assign(new PluginSubscription(), subscription);
	const subscriptions = {
		findOneOrFailByWhereOptions: jest.fn(async () => ({ success: !!own, record: own }))
	};
	const plans = { isSubscriptionRequired: jest.fn(async () => !!own) };
	const pluginTenants = {
		findByPluginAndTenant: jest.fn(async () => pluginTenant),
		findOneOrFailByIdString: jest.fn(async () => ({ success: true, record: pluginTenant }))
	};
	return new PluginSubscriptionAccessService(subscriptions as any, plans as any, pluginTenants as any);
}

const pluginTenant = (stored: Partial<PluginTenant> = {}) =>
	Object.assign(PluginTenant.create({ approvedAt: new Date(), ...(stored as any) }), { id: 'plugin-tenant-1' });

const activeSubscription = {
	status: PluginSubscriptionStatus.ACTIVE,
	scope: PluginScope.USER,
	subscriberId: 'user-1',
	endDate: new Date(Date.now() + 30 * DAY)
};

const mayUse = (service: PluginSubscriptionAccessService, userId = 'user-1') =>
	service.validatePluginAccess('plugin-1', 'tenant-1', 'organization-1', userId);

describe('PluginSubscriptionAccessService', () => {
	describe('quotas', () => {
		// The quota used to be read as "may one more user be added", for users who already had their seat.
		it('keeps the access of assigned users once every seat is taken', async () => {
			const service = accessTo(pluginTenant({ maxActiveUsers: 2, currentActiveUsers: 2 }), activeSubscription);

			await expect(mayUse(service)).resolves.toBe(true);
		});

		it('keeps the access to an installed plugin once every installation is used', async () => {
			const service = accessTo(pluginTenant({ maxInstallations: 1, currentInstallations: 1 }), activeSubscription);

			await expect(mayUse(service)).resolves.toBe(true);
		});
	});
});
