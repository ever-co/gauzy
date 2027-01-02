// `@gauzy/core` and the entities drag in the whole graph; the service only needs the request's tenant.
const mockContext = { tenantId: 'tenant-a' as string | null };
jest.mock('@gauzy/core', () => ({
	MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
	parseFindOptionsRelations: (relations: string[]) => relations,
	RequestContext: { currentTenantId: () => mockContext.tenantId }
}));
jest.mock('./registry-crud.service', () => ({
	RegistryTenantAwareCrudService: class {
		get ormType() {
			return 'typeorm';
		}
	}
}));
jest.mock('../entities/plugin-billing.entity', () => ({ PluginBilling: class PluginBilling {} }));
jest.mock('../entities/plugin-subscription.entity', () => ({ PluginSubscription: class PluginSubscription {} }));
jest.mock('../repositories', () => ({}));

import { PluginBillingStatus } from '@gauzy/contracts';
import { PluginBillingService } from './plugin-billing.service';

/**
 * `GET /plugins/:pluginId/subscriptions/:subscriptionId/billings` (with or without `?status=`) and `.../summary` read
 * through the repository, past the base service's tenant scope, filtered by the subscription id of the path alone: a
 * subscription id of another tenant read that tenant's billing records and totals.
 */
describe('PluginBillingService tenant scope', () => {
	let where: Array<[string, Record<string, unknown>?]>;
	let find: jest.Mock;
	let service: PluginBillingService;

	beforeEach(() => {
		mockContext.tenantId = 'tenant-a';
		where = [];
		const queryBuilder: any = {
			leftJoinAndSelect: () => queryBuilder,
			where: (clause: string, params?: Record<string, unknown>) => (where.push([clause, params]), queryBuilder),
			andWhere: (clause: string, params?: Record<string, unknown>) => (
				where.push([clause, params]),
				queryBuilder
			),
			orderBy: () => queryBuilder,
			getMany: async () => []
		};
		find = jest.fn(async () => []);
		service = new PluginBillingService({ createQueryBuilder: () => queryBuilder, find } as any, {} as any);
	});

	it('lists the billings of a subscription in the caller’s tenant only', async () => {
		await service.findBillings({ subscriptionId: 'subscription-b' } as any);

		expect(where).toContainEqual(['billing.tenantId = :tenantId', { tenantId: 'tenant-a' }]);
		expect(where).toContainEqual([
			'billing.subscriptionId = :subscriptionId',
			{ subscriptionId: 'subscription-b' }
		]);
	});

	it('filters on the amount column', async () => {
		await service.findBillings({ amountRange: { min: 5, max: 10 } } as any);

		expect(where).toContainEqual([
			'billing.amount BETWEEN :minAmount AND :maxAmount',
			{ minAmount: 5, maxAmount: 10 }
		]);
	});

	it('sums the billings of a subscription in the caller’s tenant only', async () => {
		await service.getBillingSummary('subscription-b');

		expect(find).toHaveBeenCalledWith(
			expect.objectContaining({ where: { subscriptionId: 'subscription-b', tenantId: 'tenant-a' } })
		);
	});

	it('lists the overdue billings of the caller’s tenant only', async () => {
		await service.getOverdueBillings();

		expect(find.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant-a' });
	});

	it('reads nothing without a tenant', async () => {
		mockContext.tenantId = null;

		await expect(service.findBillings({ subscriptionId: 'subscription-b' } as any)).resolves.toEqual([]);
		await expect(service.getOverdueBillings()).resolves.toEqual([]);
		await expect(service.getBillingSummary('subscription-b')).resolves.toMatchObject({ totalBillings: 0 });
		expect(where).toEqual([]);
		expect(find).not.toHaveBeenCalled();
	});
});

describe('PluginBillingService.getBillingSummary', () => {
	it('adds the amounts up as money', async () => {
		mockContext.tenantId = 'tenant-a';
		const bills = [
			{ amount: 0.1, currency: 'USD', status: PluginBillingStatus.PAID },
			{ amount: 0.2, currency: 'USD', status: PluginBillingStatus.PAID },
			{ amount: 20, currency: 'USD', status: PluginBillingStatus.PENDING }
		];
		const service = new PluginBillingService({ find: async () => bills } as any, {} as any);

		await expect(service.getBillingSummary('subscription-1')).resolves.toMatchObject({
			totalAmount: 20.3,
			paidAmount: 0.3,
			pendingAmount: 20
		});
	});
});

/**
 * The publisher's and operator's `PUT` writes through `updateInAnyTenant`. A body with nothing left to write used to be
 * a no-op (the tenant-scoped `update` answers it so); TypeORM refuses an `UPDATE` without values, which would be a 500.
 */
describe('PluginBillingService.updateInAnyTenant', () => {
	it('writes nothing for a change that names no field, and the named fields otherwise', async () => {
		const update = jest.fn(async () => ({ affected: 1 }));
		const service = new PluginBillingService({ update } as any, {} as any);

		await service.updateInAnyTenant('bill-1', {} as any);
		await service.updateInAnyTenant('bill-1', { status: undefined } as any);
		expect(update).not.toHaveBeenCalled();

		await service.updateInAnyTenant('bill-1', { amount: 5 } as any);
		expect(update).toHaveBeenCalledWith({ id: 'bill-1' }, { amount: 5 });
	});
});
