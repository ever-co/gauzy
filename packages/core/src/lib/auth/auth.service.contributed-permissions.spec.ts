/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller (see
 * `user.email-lookup.spec.ts` for the cycle it avoids).
 */
import '../core/entities/internal';

import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { IPermissionContribution } from '../core/context/types';
import { AuthService } from './auth.service';

const { INVOICES_VIEW, INVOICES_EDIT, ORG_TEAM_VIEW } = PermissionsEnum;

/**
 * `GET /auth/permissions` answers a client that asks whether the caller holds one of some permissions. It counts the
 * rows of the role, which know nothing of what a contributor added to the caller or left out.
 */
describe('AuthService.hasPermissions and a contributed authorization state', () => {
	function serviceOver(roleHolds: PermissionsEnum[], permissionContribution?: IPermissionContribution) {
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
			id: 'user-1',
			tenantId: 'tenant-1',
			roleId: 'role-1',
			...(permissionContribution && { permissionContribution })
		} as any);
		const asked: PermissionsEnum[][] = [];
		const countBy = async ({ rolePermissions }: any): Promise<number> => {
			const permissions: PermissionsEnum[] = rolePermissions.permission.value;
			asked.push(permissions);
			return permissions.some((permission) => roleHolds.includes(permission)) ? 1 : 0;
		};
		const service: AuthService = Object.assign(Object.create(AuthService.prototype), { roleService: { countBy } });

		return { service, asked };
	}

	afterEach(() => jest.restoreAllMocks());

	it('asks the role about every permission when nothing was contributed', async () => {
		const { service, asked } = serviceOver([INVOICES_EDIT]);

		await expect(service.hasPermissions([INVOICES_VIEW, INVOICES_EDIT])).resolves.toBe(true);
		await expect(service.hasPermissions([ORG_TEAM_VIEW])).resolves.toBe(false);
		expect(asked).toEqual([[INVOICES_VIEW, INVOICES_EDIT], [ORG_TEAM_VIEW]]);
	});

	it('says yes to a permission a contributor added', async () => {
		const { service } = serviceOver([], { added: [INVOICES_VIEW], ceiling: null });

		await expect(service.hasPermissions([INVOICES_VIEW])).resolves.toBe(true);
		await expect(service.hasPermissions([INVOICES_EDIT])).resolves.toBe(false);
	});

	it('says no to a permission of the role that the ceiling leaves out', async () => {
		const { service, asked } = serviceOver([INVOICES_VIEW, INVOICES_EDIT], { added: [], ceiling: [INVOICES_VIEW] });

		await expect(service.hasPermissions([INVOICES_EDIT])).resolves.toBe(false);
		await expect(service.hasPermissions([INVOICES_EDIT, INVOICES_VIEW])).resolves.toBe(true);
		expect(asked).toEqual([[INVOICES_VIEW]]);
	});
});
