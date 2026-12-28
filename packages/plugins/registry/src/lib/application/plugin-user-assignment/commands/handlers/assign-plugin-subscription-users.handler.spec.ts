// The services drag in the entity graph; the handler only calls the ones it is handed.
jest.mock('../../../../domain/services/plugin-subscription-access.service', () => ({
	PluginSubscriptionAccessService: class {}
}));
jest.mock('../../../../domain/services/plugin-subscription.service', () => ({ PluginSubscriptionService: class {} }));
jest.mock('../../../../domain/services/plugin-tenant.service', () => ({ PluginTenantService: class {} }));
jest.mock('../../../../domain/services/plugin-user-assignment.service', () => ({
	PluginUserAssignmentService: class {}
}));
jest.mock('../assign-plugin-subscription-users.command', () => ({
	AssignPluginSubscriptionUsersCommand: class {}
}));

import { BadRequestException } from '@nestjs/common';
import { AssignPluginSubscriptionUsersCommandHandler } from './assign-plugin-subscription-users.handler';

describe('AssignPluginSubscriptionUsersCommandHandler', () => {
	function arrange(alreadyAssigned: string[] = []) {
		const access = {
			requireAssignmentPermission: jest.fn(async () => undefined),
			findApplicableSubscription: jest.fn(async () => ({ id: 'parent-1' }))
		};
		const subscriptions = {
			findAssignedUserIds: jest.fn(async () => alreadyAssigned),
			createChildSubscriptions: jest.fn(async (_parent: string, userIds: string[]) => userIds)
		};
		const assignments = { assignUsersToPlugin: jest.fn(async (_id: string, userIds: string[]) => userIds) };
		const pluginTenants = { findOrCreate: jest.fn(async () => 'plugin-tenant-1') };
		const handler = new AssignPluginSubscriptionUsersCommandHandler(
			access as any,
			subscriptions as any,
			assignments as any,
			pluginTenants as any
		);
		const assign = (userIds: string[]) =>
			handler.execute({
				pluginId: 'plugin-1',
				assignDto: { userIds },
				tenantId: 'tenant-1',
				organizationId: 'organization-1',
				requestingUserId: 'admin-1'
			} as any);
		return { subscriptions, assignments, assign };
	}

	it('grants no subscription when the user quota refuses the assignment', async () => {
		const { subscriptions, assignments, assign } = arrange();
		assignments.assignUsersToPlugin.mockRejectedValue(new BadRequestException('Would exceed maximum limit'));

		await expect(assign(['user-1'])).rejects.toBeInstanceOf(BadRequestException);
		expect(subscriptions.createChildSubscriptions).not.toHaveBeenCalled();
	});

	it('takes a seat only for the users who are not assigned yet', async () => {
		const { subscriptions, assignments, assign } = arrange(['user-1']);

		await expect(assign(['user-1', 'user-2'])).resolves.toMatchObject({ assignedUsers: 1 });
		expect(assignments.assignUsersToPlugin.mock.calls[0][1]).toEqual(['user-2']);
		expect(subscriptions.createChildSubscriptions.mock.calls[0][1]).toEqual(['user-2']);
	});

	it('takes no seat when every user is assigned already', async () => {
		const { assignments, assign } = arrange(['user-1']);

		await expect(assign(['user-1'])).resolves.toMatchObject({ assignedUsers: 0 });
		expect(assignments.assignUsersToPlugin).not.toHaveBeenCalled();
	});
});
