import { RolesEnum } from '@gauzy/contracts';
import { INVENTORY_PERMISSIONS, InventoryPermission } from './inventory.permissions';

describe('INVENTORY_PERMISSIONS', () => {
	it('names only roles a tenant is provisioned with', () => {
		const provisioned: string[] = Object.values(RolesEnum);
		const named = INVENTORY_PERMISSIONS.flatMap((contribution) => contribution.defaultFor ?? []);

		expect(named.filter((role) => !provisioned.includes(role))).toEqual([]);
	});

	it('lets the bookkeeping role read stock and stock transfers, and change neither', () => {
		const forBookkeeping = INVENTORY_PERMISSIONS.filter((contribution) =>
			(contribution.defaultFor ?? []).includes(RolesEnum.DATA_ENTRY)
		).map((contribution) => contribution.value);

		expect(forBookkeeping).toEqual([InventoryPermission.STOCK_VIEW, InventoryPermission.STOCK_TRANSFER_VIEW]);
	});
});
