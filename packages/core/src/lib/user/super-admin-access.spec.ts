/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../core/entities/internal';
import { ForbiddenException } from '@nestjs/common';
import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { EmployeeService } from '../employee/employee.service';
import { UserOrganizationService } from '../user-organization/user-organization.services';

/**
 * An Admin may not delete a Super Admin's account, nor their membership of an organization. Suspending, withdrawing or
 * restoring that membership has the same effect and follows the same rule, as does removing their employee record.
 */

const ADMIN_ID = 'user-admin';
const TARGET_ID = 'user-target';
const ROW_ID = 'row-of-the-target';
const SCOPE = { organizationId: 'organization-1', tenantId: 'tenant-1' };

interface Caller {
	id: string;
	role: RolesEnum;
	permissions: PermissionsEnum[];
}

const ADMIN: Caller = {
	id: ADMIN_ID,
	role: RolesEnum.ADMIN,
	permissions: [PermissionsEnum.ORG_USERS_EDIT, PermissionsEnum.ORG_EMPLOYEES_EDIT]
};
const SUPER_ADMIN: Caller = { ...ADMIN, role: RolesEnum.SUPER_ADMIN };
const EDITOR_OF_SUPER_ADMINS: Caller = {
	...ADMIN,
	permissions: [...ADMIN.permissions, PermissionsEnum.SUPER_ADMIN_EDIT]
};

/** The base writes, so that a test sees whether one was reached. */
function spyOnWrites() {
	const base = TenantAwareCrudService.prototype;
	return [
		jest.spyOn(base, 'delete').mockResolvedValue({ affected: 1 } as never),
		jest.spyOn(base, 'update').mockResolvedValue({ affected: 1 } as never),
		jest.spyOn(base, 'softRemove').mockResolvedValue({ id: ROW_ID } as never),
		jest.spyOn(base, 'softRecover').mockResolvedValue({ id: ROW_ID } as never)
	];
}

function signIn(caller: Caller) {
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(caller.id);
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: caller.id, tenantId: SCOPE.tenantId } as never);
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(SCOPE.tenantId);
	jest.spyOn(RequestContext, 'hasRole').mockImplementation((role) => role === caller.role);
	// A tenant admin reaches every organization of the tenant, so no organization boundary applies
	jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
		caller.permissions.includes(permission as PermissionsEnum)
	);
}

function serviceOver(prototype: object, role: RolesEnum, stored: Record<string, unknown> = {}) {
	const row = { id: ROW_ID, isActive: true, isArchived: false, user: { id: TARGET_ID, role: { name: role } }, ...stored };
	const service: any = Object.create(prototype);
	Object.assign(service, {
		findOneByIdString: jest.fn(async () => row),
		recountMembersOfProjects: jest.fn(async () => undefined)
	});
	return service;
}

const membership = UserOrganizationService.prototype;
const employee = EmployeeService.prototype;

/** What each route calls. */
const REMOVALS: [string, object, (service: any) => Promise<unknown>][] = [
	['suspends a membership', membership, (service) => service.update(ROW_ID, { isActive: false })],
	['archives a membership', membership, (service) => service.update(ROW_ID, { isArchived: true })],
	['withdraws a membership', membership, (service) => service.softRemove(ROW_ID)],
	['restores a membership', membership, (service) => service.softRecover(ROW_ID)],
	['deletes an employee record', employee, (service) => service.delete(ROW_ID, { where: SCOPE })],
	['removes an employee record', employee, (service) => service.softRemovedById(ROW_ID, SCOPE)],
	['restores an employee record', employee, (service) => service.softRecoverById(ROW_ID, SCOPE)]
];

afterEach(() => jest.restoreAllMocks());

describe.each(REMOVALS)('a caller who %s', (_label, prototype, remove) => {
	const run = async (caller: Caller, role: RolesEnum) => {
		const writes = spyOnWrites();
		signIn(caller);
		const outcome = await remove(serviceOver(prototype, role)).catch((error: unknown) => error);
		const written = writes.reduce((total, write) => total + write.mock.calls.length, 0);
		return { outcome, written };
	};

	it("is refused a Super Admin's as an Admin, and nothing is written", async () => {
		const { outcome, written } = await run(ADMIN, RolesEnum.SUPER_ADMIN);

		expect(outcome).toBeInstanceOf(ForbiddenException);
		expect(written).toBe(0);
	});

	it.each([
		['an Admin, for anybody else', ADMIN, RolesEnum.EMPLOYEE],
		['a Super Admin, for another one', SUPER_ADMIN, RolesEnum.SUPER_ADMIN],
		['a role that may edit Super Admins', EDITOR_OF_SUPER_ADMINS, RolesEnum.SUPER_ADMIN],
		['the person themselves', { ...ADMIN, id: TARGET_ID }, RolesEnum.SUPER_ADMIN]
	])('goes through as before for %s', async (_who, caller, role) => {
		const { outcome, written } = await run(caller, role);

		expect(outcome).not.toBeInstanceOf(Error);
		expect(written).toBe(1);
	});
});

describe("an Admin who edits a Super Admin's membership without suspending it", () => {
	it.each([{ isDefault: true }, { isDefault: true, isActive: true }])('is let through: %j', async (changes) => {
		const [, update] = spyOnWrites();
		signIn(ADMIN);

		await serviceOver(membership, RolesEnum.SUPER_ADMIN).update(ROW_ID, changes);

		expect(update).toHaveBeenCalledWith(ROW_ID, changes);
	});
});
