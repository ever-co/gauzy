// The services drag in the entity graph; the handler only needs the caller and the ones it is handed.
jest.mock('@gauzy/core', () => ({ RequestContext: { currentUserId: () => 'admin-1' } }));
jest.mock('../../../../domain', () => ({ PluginSubscriptionService: class {}, PluginTenantService: class {} }));

import { NotFoundException } from '@nestjs/common';
import { DeletePluginSubscriptionCommand } from '../delete-plugin-subscription.command';
import { DeletePluginSubscriptionCommandHandler } from './delete-plugin-subscription.handler';

const SUBSCRIPTION = {
	id: 'subscription-1',
	pluginId: 'plugin-1',
	pluginTenantId: 'plugin-tenant-1',
	subscriberId: 'user-1'
};

function arrange({ approvedById = 'admin-1', others = [] as object[] } = {}) {
	const pluginTenant = { approvedById, removeAllowedUser: jest.fn() };
	const subscriptions = {
		findOneOrFailByIdString: jest.fn(async (id: string) => ({
			success: id === SUBSCRIPTION.id,
			record: SUBSCRIPTION
		})),
		find: jest.fn(async () => others),
		delete: jest.fn(async () => undefined)
	};
	const pluginTenants = {
		findOneByIdString: jest.fn(async () => pluginTenant),
		save: jest.fn(async () => undefined),
		deletePluginTenant: jest.fn(async () => undefined)
	};
	const handler = new DeletePluginSubscriptionCommandHandler(subscriptions as any, pluginTenants as any);
	// As the route sends it: the plugin and the subscription, no plugin tenant
	const remove = (id = 'subscription-1', pluginId = 'plugin-1') =>
		handler.execute(new DeletePluginSubscriptionCommand(id, undefined, pluginId));
	return { pluginTenant, subscriptions, pluginTenants, remove };
}

describe('DeletePluginSubscriptionCommandHandler', () => {
	it('deletes the subscription and takes its subscriber, not the caller, off the allowed users', async () => {
		const { pluginTenant, subscriptions, pluginTenants, remove } = arrange();

		await remove();

		expect(pluginTenants.findOneByIdString).toHaveBeenCalledWith('plugin-tenant-1', {
			relations: ['allowedUsers']
		});
		expect(pluginTenant.removeAllowedUser).toHaveBeenCalledWith('user-1');
		expect(subscriptions.delete).toHaveBeenCalledWith('subscription-1');
		expect(pluginTenants.deletePluginTenant).not.toHaveBeenCalled();
	});

	it('answers 404 for a subscription that is missing or of another plugin, and deletes nothing', async () => {
		const { subscriptions, remove } = arrange();

		await expect(remove('missing')).rejects.toBeInstanceOf(NotFoundException);
		await expect(remove('subscription-1', 'plugin-2')).rejects.toBeInstanceOf(NotFoundException);
		expect(subscriptions.delete).not.toHaveBeenCalled();
	});

	it('deletes the plugin tenant with its approver only when nobody else subscribes through it', async () => {
		const alone = arrange({ approvedById: 'user-1' });
		await alone.remove();
		expect(alone.pluginTenants.deletePluginTenant).toHaveBeenCalledWith('plugin-tenant-1');

		const shared = arrange({ approvedById: 'user-1', others: [{ id: 'subscription-2' }] });
		await shared.remove();
		expect(shared.pluginTenants.deletePluginTenant).not.toHaveBeenCalled();
	});
});
