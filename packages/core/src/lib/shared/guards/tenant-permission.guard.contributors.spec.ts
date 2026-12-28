import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { environment as env } from '@gauzy/config';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../../core/context';
import { IPermissionContribution } from '../../core/context/types';
import { TenantPermissionGuard } from './tenant-permission.guard';

// The guard only uses the service as a DI token plus one method; loading the real one would pull in
// the whole entity graph for a unit test.
jest.mock('../../role-permission/role-permission.service', () => ({ RolePermissionService: class {} }));

const TENANT_ID = '1f3c5a7e-0000-4000-8000-000000000001';
const ROLE_ID = '1f3c5a7e-0000-4000-8000-0000000000aa';

/** A route that needs any one of the permissions. */
function routeNeeding(...permissions: PermissionsEnum[]): ExecutionContext {
	const handler = (): void => undefined;
	Reflect.defineMetadata(PERMISSIONS_METADATA, permissions, handler);
	const request = {
		method: 'GET',
		headers: { 'tenant-id': TENANT_ID },
		rawHeaders: ['tenant-id', TENANT_ID],
		query: {},
		params: {},
		body: {}
	};

	return {
		getType: () => 'http',
		getHandler: () => handler,
		getClass: () => class Controller {},
		switchToHttp: () => ({ getRequest: () => request })
	} as unknown as ExecutionContext;
}

function guardOver(tenantHolds: PermissionsEnum[], contribution?: IPermissionContribution) {
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_ID as ID);
	jest.spyOn(RequestContext, 'currentRoleId').mockReturnValue(ROLE_ID as ID);
	jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
		id: 'user-1',
		tenantId: TENANT_ID,
		...(contribution && { permissionContribution: contribution })
	} as any);

	const cache = new Map<string, unknown>();
	const cacheManager = {
		get: async (key: string) => cache.get(key),
		set: async (key: string, value: unknown) => {
			cache.set(key, value);
		}
	};
	const checkRolePermission = jest.fn(async (_tenantId: ID, _roleId: ID, asked: PermissionsEnum[]) =>
		asked.some((permission) => tenantHolds.includes(permission))
	);
	const guard = new TenantPermissionGuard(cacheManager as any, new Reflector(), { checkRolePermission } as any);

	return { guard, checkRolePermission, cache };
}

describe('TenantPermissionGuard and a contributed authorization state', () => {
	const { INVOICES_VIEW, INVOICES_EDIT, ORG_TEAM_VIEW } = PermissionsEnum;

	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	it('asks the tenant for the declared permissions when nothing was contributed', async () => {
		const { guard, checkRolePermission } = guardOver([INVOICES_VIEW]);

		await expect(guard.canActivate(routeNeeding(INVOICES_VIEW, INVOICES_EDIT))).resolves.toBe(true);

		expect(checkRolePermission).toHaveBeenCalledWith(TENANT_ID, ROLE_ID, [INVOICES_VIEW, INVOICES_EDIT]);
	});

	it('lets a permission through that a contributor added and no role of the tenant holds', async () => {
		const { guard, checkRolePermission, cache } = guardOver([], { added: [INVOICES_VIEW], ceiling: null });

		await expect(guard.canActivate(routeNeeding(INVOICES_VIEW))).resolves.toBe(true);

		// It is this user's: the verdict the users of the role share is neither read nor written.
		expect(checkRolePermission).not.toHaveBeenCalled();
		expect(cache.size).toBe(0);
	});

	it('refuses a permission outside the ceiling, although the tenant holds it', async () => {
		const { guard, checkRolePermission } = guardOver([INVOICES_VIEW], { added: [], ceiling: [ORG_TEAM_VIEW] });

		await expect(guard.canActivate(routeNeeding(INVOICES_VIEW))).resolves.toBe(false);

		expect(checkRolePermission).not.toHaveBeenCalled();
	});

	it('asks about the permissions within the ceiling alone', async () => {
		const { guard, checkRolePermission } = guardOver([INVOICES_EDIT], { added: [], ceiling: [INVOICES_VIEW] });

		await expect(guard.canActivate(routeNeeding(INVOICES_VIEW, INVOICES_EDIT))).resolves.toBe(false);

		expect(checkRolePermission).toHaveBeenCalledWith(TENANT_ID, ROLE_ID, [INVOICES_VIEW]);
	});

	describe('for a super admin, whom the installation exempts', () => {
		const exemption = env as { allowSuperAdminRole?: boolean };
		const configured = exemption.allowSuperAdminRole;

		beforeEach(() => (exemption.allowSuperAdminRole = true));
		afterEach(() => (exemption.allowSuperAdminRole = configured));

		it.each([
			['nothing was contributed', undefined, true],
			['a permission was added', { added: [INVOICES_VIEW], ceiling: null }, true],
			['a ceiling leaves the permission out', { added: [], ceiling: [ORG_TEAM_VIEW] }, false]
		])('when %s', async (_what, contribution: IPermissionContribution | undefined, allowed) => {
			const { guard } = guardOver([], contribution);
			jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);

			await expect(guard.canActivate(routeNeeding(INVOICES_EDIT))).resolves.toBe(allowed);
		});

		it('leaves a route that needs no permission open, whatever the ceiling', async () => {
			const { guard, checkRolePermission } = guardOver([], { added: [], ceiling: [] });
			jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);

			await expect(guard.canActivate(routeNeeding())).resolves.toBe(true);

			expect(checkRolePermission).not.toHaveBeenCalled();
		});
	});

	it('decides about any other permission as before for a user somebody contributed to', async () => {
		const { guard } = guardOver([ORG_TEAM_VIEW], { added: [INVOICES_VIEW], ceiling: null });

		await expect(guard.canActivate(routeNeeding(ORG_TEAM_VIEW))).resolves.toBe(true);
		await expect(guard.canActivate(routeNeeding(INVOICES_EDIT))).resolves.toBe(false);
	});
});
