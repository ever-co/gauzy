import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud/tenant-aware-crud.service';
import { OrganizationVendorService } from './organization-vendor.service';

/** Whoever may write expenses may add a vendor. The same route must not let them change one that exists. */
describe('OrganizationVendorService.create', () => {
	const VENDOR_ID = 'd1000000-0000-4000-8000-000000000001';

	let permissions: PermissionsEnum[];
	let written: jest.SpyInstance;
	let count: jest.Mock;
	let service: OrganizationVendorService;

	beforeEach(() => {
		permissions = [PermissionsEnum.EMPLOYEE_EXPENSES_EDIT];
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1', tenantId: 'tenant-1' } as any);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			permissions.includes(permission)
		);
		written = jest
			.spyOn(TenantAwareCrudService.prototype, 'create')
			.mockImplementation(async (entity) => entity as never);
		count = jest.fn(async () => 1);
		service = new OrganizationVendorService({ count, manager: {} } as any, { count } as any);
	});

	afterEach(() => jest.restoreAllMocks());

	it('adds a vendor for an expense editor', async () => {
		await expect(service.create({ name: 'Paper shop' })).resolves.toEqual({ name: 'Paper shop' });
	});

	it('refuses an expense editor who names a stored vendor', async () => {
		await expect(service.create({ id: VENDOR_ID, name: 'Renamed' })).rejects.toBeInstanceOf(ForbiddenException);
		expect(written).not.toHaveBeenCalled();
	});

	it('changes a stored vendor for an organization editor, as the edit route does', async () => {
		permissions = [PermissionsEnum.ALL_ORG_EDIT];

		await service.create({ id: VENDOR_ID, name: 'Renamed' });

		expect(written).toHaveBeenCalledWith({ id: VENDOR_ID, name: 'Renamed' });
	});
});
