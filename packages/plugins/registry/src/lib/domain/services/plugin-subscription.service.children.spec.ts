// The entity and the repositories drag in the core's entity graph; the service only needs the store it is given.
jest.mock('@gauzy/core', () => ({ parseFindOptionsRelations: (relations: string[]) => relations }));
jest.mock('./registry-crud.service', () => ({ RegistryTenantAwareCrudService: class {} }));
jest.mock('../entities', () => ({}));
jest.mock('../repositories', () => ({}));

import { PluginSubscriptionStatus } from '@gauzy/contracts';
import { FindOperator } from 'typeorm';
import { PluginSubscriptionService } from './plugin-subscription.service';

const { ACTIVE, CANCELLED, PENDING, TRIAL } = PluginSubscriptionStatus;
const trialEndDate = new Date('2026-01-08T00:00:00Z');

/** The service over rows kept in memory, below a parent subscription in the given status. */
function childrenOf(status: PluginSubscriptionStatus) {
	const parent = {
		id: 'parent-1',
		pluginId: 'plugin-1',
		pluginTenantId: 'plugin-tenant-1',
		planId: 'plan-1',
		status,
		trialEndDate
	};
	const rows: any[] = [];
	const holds = (value: unknown, condition: unknown): boolean => {
		if (!(condition instanceof FindOperator)) return value === condition;
		return condition.type === 'in' ? (condition.value as any).includes(value) : value !== condition.value;
	};
	const matching = (where: object) =>
		rows.filter((row) => Object.entries(where).every(([key, condition]) => holds(row[key], condition)));

	const service: any = new PluginSubscriptionService({} as any, {} as any);
	Object.assign(service, {
		find: async ({ where }: any) => matching(where),
		findOneOrFailByWhereOptions: async (where: object) => {
			const [record] = matching(where);
			return { success: !!record, record };
		},
		findOneOrFailByIdString: async (id: string) => ({
			success: true,
			record: id === parent.id ? parent : rows.find((row) => row.id === id)
		}),
		create: async (input: object) => {
			const row = { id: `child-${rows.length + 1}`, ...input };
			rows.push(row);
			return row;
		},
		update: async (id: string, changes: object) => Object.assign(rows.find((row) => row.id === id), changes),
		save: async (row: object) => row
	});
	return {
		rows,
		assign: (...userIds: string[]) =>
			(service as PluginSubscriptionService).createChildSubscriptions('parent-1', userIds, 'tenant-1'),
		revoke: (...userIds: string[]) =>
			(service as PluginSubscriptionService).revokeChildSubscriptions('parent-1', userIds)
	};
}

describe('the subscriptions of the users a plugin is assigned to', () => {
	it('end with the trial of the subscription they come from', async () => {
		const { assign, rows } = childrenOf(TRIAL);

		await assign('user-1');

		expect(rows[0]).toMatchObject({ status: TRIAL, trialEndDate });
	});

	it.each([ACTIVE, PENDING, TRIAL])('are revoked when they are %s', async (status) => {
		const { assign, revoke, rows } = childrenOf(status);
		await assign('user-1');

		await expect(revoke('user-1')).resolves.toHaveLength(1);
		expect(rows[0].status).toBe(CANCELLED);
	});

	it('are not revoked twice', async () => {
		const { assign, revoke } = childrenOf(ACTIVE);
		await assign('user-1');
		await revoke('user-1');

		await expect(revoke('user-1')).resolves.toEqual([]);
	});
});
