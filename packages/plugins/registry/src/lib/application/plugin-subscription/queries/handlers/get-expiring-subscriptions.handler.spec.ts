/**
 * `GET /plugins/subscriptions/analytics/expiring` asks for no permission and answered every subscription of the tenant
 * that was about to end, with its subscriber. Whoever configures the tenant's plugins still reads them all; anyone else
 * reads their own.
 */
const mockContext = { permissions: [] as string[] };

jest.mock('@gauzy/core', () => ({
	RequestContext: {
		currentUserId: () => 'user-1',
		hasPermission: (permission: string) => mockContext.permissions.includes(permission)
	}
}));
jest.mock('../../../../domain', () => ({ PluginSubscriptionService: class {} }));

import { PermissionsEnum, PluginSubscriptionStatus } from '@gauzy/contracts';
import { GetExpiringSubscriptionsQuery } from '../get-expiring-subscriptions.query';
import { GetExpiringSubscriptionsQueryHandler } from './get-expiring-subscriptions.handler';

async function conditionsRead(permissions: string[]): Promise<Array<Record<string, unknown>>> {
	mockContext.permissions = permissions;
	const read: Array<Record<string, unknown>> = [];
	const service = {
		find: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
			read.push(where);
			return [];
		}),
		findAll: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
			read.push(where);
			return { items: [], total: 0 };
		})
	};
	await new GetExpiringSubscriptionsQueryHandler(service as never).execute(new GetExpiringSubscriptionsQuery(7));
	return read;
}

describe('the subscriptions about to end', () => {
	it('are the caller’s own without the grant to configure plugins', async () => {
		const [ending, trials] = await conditionsRead([PermissionsEnum.PLUGIN_VIEW]);

		expect(ending).toMatchObject({ subscriberId: 'user-1' });
		expect(trials).toMatchObject({ subscriberId: 'user-1', status: PluginSubscriptionStatus.TRIAL });
	});

	it('are the whole tenant’s with it', async () => {
		const [ending, trials] = await conditionsRead([PermissionsEnum.PLUGIN_CONFIGURE]);

		expect(ending).not.toHaveProperty('subscriberId');
		expect(trials).not.toHaveProperty('subscriberId');
	});
});
