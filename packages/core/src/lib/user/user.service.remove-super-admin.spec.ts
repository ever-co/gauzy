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
import { UserService } from './user.service';

/**
 * An Admin may not edit a Super Admin, nor remove one from an organization. Deleting, suspending and restoring the
 * account itself follow the same rule; every other account is removed as before.
 */

const ADMIN_ID = 'user-admin';
const TARGET_ID = 'user-target';

const ADMIN_PERMISSIONS = [
	PermissionsEnum.ORG_USERS_EDIT,
	PermissionsEnum.ALL_ORG_EDIT,
	PermissionsEnum.ACCESS_DELETE_ACCOUNT,
	PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
];

interface Caller {
	id: string;
	role: RolesEnum;
	permissions: PermissionsEnum[];
}

const ADMIN: Caller = { id: ADMIN_ID, role: RolesEnum.ADMIN, permissions: ADMIN_PERMISSIONS };

function serviceFor(caller: Caller, targetRole: RolesEnum) {
	const target = { id: TARGET_ID, email: 'target@example.com', role: { name: targetRole } };
	const transaction = jest.fn(async () => ({ affected: 1 }));
	const service: any = Object.create(UserService.prototype);
	Object.assign(service, {
		findOneByIdString: jest.fn(async () => target),
		_employeeService: { findOneByUserId: jest.fn(async () => null) },
		typeOrmRepository: { manager: { transaction } }
	});
	jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(caller.id);
	jest.spyOn(RequestContext, 'currentOAuthAppScopes').mockReturnValue(null as never);
	jest.spyOn(RequestContext, 'currentRequest').mockReturnValue({} as never);
	jest.spyOn(RequestContext, 'currentToken').mockReturnValue(null);
	jest.spyOn(RequestContext, 'hasRole').mockImplementation((role) => role === caller.role);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) =>
		caller.permissions.includes(permission as PermissionsEnum)
	);
	const softRemove = jest.spyOn(TenantAwareCrudService.prototype, 'softRemove').mockResolvedValue(target as never);
	const softRecover = jest.spyOn(TenantAwareCrudService.prototype, 'softRecover').mockResolvedValue(target as never);
	const written = { delete: transaction, softRemove, softRecover };
	return { service: service as UserService, written };
}

afterEach(() => jest.restoreAllMocks());

describe.each(['delete', 'softRemove', 'softRecover'] as const)('UserService.%s: whose account it is', (method) => {
	it("refuses a Super Admin's account to an Admin, and changes nothing", async () => {
		const { service, written } = serviceFor(ADMIN, RolesEnum.SUPER_ADMIN);

		await expect(service[method](TARGET_ID)).rejects.toBeInstanceOf(ForbiddenException);

		expect(written[method]).not.toHaveBeenCalled();
	});

	it('leaves every other account to an Admin', async () => {
		const { service, written } = serviceFor(ADMIN, RolesEnum.EMPLOYEE);

		await service[method](TARGET_ID);

		expect(written[method]).toHaveBeenCalledTimes(1);
	});

	it('lets a Super Admin act on another one', async () => {
		const superAdmin = { ...ADMIN, role: RolesEnum.SUPER_ADMIN };
		const { service, written } = serviceFor(superAdmin, RolesEnum.SUPER_ADMIN);

		await service[method](TARGET_ID);

		expect(written[method]).toHaveBeenCalledTimes(1);
	});

	it('lets a role that may edit Super Admins act on one', async () => {
		const permissions = [...ADMIN_PERMISSIONS, PermissionsEnum.SUPER_ADMIN_EDIT];
		const { service, written } = serviceFor({ ...ADMIN, permissions }, RolesEnum.SUPER_ADMIN);

		await service[method](TARGET_ID);

		expect(written[method]).toHaveBeenCalledTimes(1);
	});

	it('never refuses the own account', async () => {
		const { service, written } = serviceFor({ ...ADMIN, id: TARGET_ID }, RolesEnum.SUPER_ADMIN);

		await service[method](TARGET_ID);

		expect(written[method]).toHaveBeenCalledTimes(1);
	});
});
