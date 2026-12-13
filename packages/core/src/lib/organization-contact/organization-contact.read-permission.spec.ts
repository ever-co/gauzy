/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { ExecutionContext, Logger, Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { ID, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { PermissionGuard } from '../shared/guards/permission.guard';
import { DEFAULT_ROLE_PERMISSIONS } from '../role-permission/default-role-permissions';
import { OrganizationContactController } from './organization-contact.controller';
import { OrganizationContactResolver } from './organization-contact.resolver';

/**
 * The contact book is read with ORG_CONTACT_VIEW: the list (`GET /organization-contact`),
 * one contact (`/:id`) and an employee's contacts (`/employee/:employeeId`), on REST and on GraphQL, as the page and the
 * count always were. These run the real `PermissionGuard` over the real route and field metadata, for a caller holding
 * exactly the default permissions of each role.
 */
const TENANT_ID = '1f3c5a7e-0000-4000-8000-000000000001';
const ROLE_ID = '1f3c5a7e-0000-4000-8000-0000000000aa';

type Surface = { target: Type<unknown>; handler: string };

const REST = (handler: string): Surface => ({ target: OrganizationContactController, handler });
const GRAPHQL = (handler: string): Surface => ({ target: OrganizationContactResolver, handler });

/** Every read of the contact book, on both surfaces. */
const READS: Record<string, Surface> = {
	'GET /organization-contact': REST('findAll'),
	'GET /organization-contact/:id': REST('findById'),
	'GET /organization-contact/employee/:employeeId': REST('findByEmployee'),
	'GET /organization-contact/pagination': REST('pagination'),
	'GET /organization-contact/count': REST('getCount'),
	'query organizationContacts': GRAPHQL('organizationContacts'),
	'query organizationContact': GRAPHQL('organizationContact'),
	'query organizationContactsByEmployee': GRAPHQL('organizationContactsByEmployee'),
	'query organizationContactCount': GRAPHQL('organizationContactCount')
};

function contextFor({ target, handler }: Surface): ExecutionContext {
	return {
		getType: () => 'http',
		getHandler: () => (target as any).prototype[handler],
		getClass: () => target,
		switchToHttp: () => ({ getRequest: () => ({ headers: {}, method: 'GET' }) })
	} as unknown as ExecutionContext;
}

function actAs(role: RolesEnum, permissions: readonly string[]) {
	const user = {
		id: 'user-1',
		tenantId: TENANT_ID,
		roleId: ROLE_ID,
		role: { id: ROLE_ID, name: role, tenantId: TENANT_ID },
		permissions: [...permissions]
	};
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user as any);
	jest.spyOn(RequestContext, 'currentPermissions').mockReturnValue([...permissions] as PermissionsEnum[]);
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_ID as ID);
	jest.spyOn(RequestContext, 'currentRoleId').mockReturnValue(ROLE_ID as ID);
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-1' as ID);
	jest.spyOn(RequestContext, 'currentRoleName').mockReturnValue(role);
}

const guard = () =>
	new PermissionGuard({ get: jest.fn(async () => null), set: jest.fn() } as any, new Reflector(), {
		checkRolePermission: jest.fn(async () => false)
	} as any);

/** Which reads a caller with exactly these permissions is let through. */
async function readable(role: RolesEnum, permissions: readonly string[]): Promise<Record<string, boolean>> {
	actAs(role, permissions);
	const verdicts: Record<string, boolean> = {};
	for (const [read, surface] of Object.entries(READS)) {
		verdicts[read] = await guard().canActivate(contextFor(surface));
	}
	return verdicts;
}

const defaultsOf = (role: RolesEnum): readonly string[] =>
	DEFAULT_ROLE_PERMISSIONS.find((entry) => entry.role === role)?.defaultEnabledPermissions ?? [];

const every = (verdict: boolean) => Object.fromEntries(Object.keys(READS).map((read) => [read, verdict]));

describe('Organization contact reads take ORG_CONTACT_VIEW', () => {
	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		// The refusals are logged by the guard; the verdicts are what is asserted.
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	});
	afterEach(() => jest.restoreAllMocks());

	it('states ORG_CONTACT_VIEW on the list, the one contact and the employee look-up, on both surfaces', () => {
		const metadata = (surface: Surface) =>
			Reflect.getMetadata(PERMISSIONS_METADATA, (surface.target as any).prototype[surface.handler]);

		for (const read of [
			'GET /organization-contact',
			'GET /organization-contact/:id',
			'GET /organization-contact/employee/:employeeId',
			'query organizationContacts',
			'query organizationContact',
			'query organizationContactsByEmployee'
		]) {
			expect({ read, permissions: metadata(READS[read]) }).toEqual({
				read,
				permissions: [PermissionsEnum.ORG_CONTACT_VIEW]
			});
		}
	});

	it('refuses every read to a member without ORG_CONTACT_VIEW', async () => {
		expect(
			await readable(RolesEnum.EMPLOYEE, [PermissionsEnum.ORG_PROJECT_VIEW, PermissionsEnum.INVOICES_VIEW])
		).toEqual(every(false));
	});

	it('lets a holder of ORG_CONTACT_VIEW alone through every read', async () => {
		expect(await readable(RolesEnum.EMPLOYEE, [PermissionsEnum.ORG_CONTACT_VIEW])).toEqual(every(true));
	});

	it.each([RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN, RolesEnum.EMPLOYEE, RolesEnum.MANAGER])(
		'lets the default %s role read the contacts',
		async (role) => {
			expect(await readable(role, defaultsOf(role))).toEqual(every(true));
		}
	);

	it.each([RolesEnum.VIEWER, RolesEnum.CANDIDATE, RolesEnum.INTERVIEWER, RolesEnum.DATA_ENTRY])(
		'refuses the contacts to the default %s role',
		async (role) => {
			expect(await readable(role, defaultsOf(role))).toEqual(every(false));
		}
	);
});
