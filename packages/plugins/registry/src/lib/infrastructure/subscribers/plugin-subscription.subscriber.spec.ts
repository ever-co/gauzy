// The entity drags in the core's entity graph; the subscriber only reads the rows it is handed.
jest.mock('../../domain/entities/plugin-subscription.entity', () => ({ PluginSubscription: class {} }));

import { PluginSubscriptionStatus } from '@gauzy/contracts';
import { PluginSubscriptionSubscriber } from './plugin-subscription.subscriber';

const { ACTIVE, CANCELLED, EXPIRED, SUSPENDED } = PluginSubscriptionStatus;

describe('PluginSubscriptionSubscriber', () => {
	const subscriber = new PluginSubscriptionSubscriber({ subscribers: [] } as any);

	const load = async (row: object) => {
		const entity: any = { id: 'subscription-1', endDate: new Date('2026-01-01T00:00:00Z'), ...row };
		await subscriber.afterLoad(entity);
		return entity.status;
	};

	it('reads an ended subscription as expired', async () => {
		await expect(load({ status: ACTIVE })).resolves.toBe(EXPIRED);
		await expect(load({ status: ACTIVE, parentId: 'parent-1' })).resolves.toBe(EXPIRED);
		await expect(load({ status: SUSPENDED })).resolves.toBe(EXPIRED);
	});

	// Read as expired, it came back with the renewal of its parent.
	it('leaves an ended child suspended', async () => {
		await expect(load({ status: SUSPENDED, parentId: 'parent-1' })).resolves.toBe(SUSPENDED);
	});

	it('leaves a cancelled one, and one that has not ended, as they are', async () => {
		await expect(load({ status: CANCELLED, parentId: 'parent-1' })).resolves.toBe(CANCELLED);
		await expect(load({ status: ACTIVE, endDate: new Date(Date.now() + 86400000) })).resolves.toBe(ACTIVE);
	});
});
