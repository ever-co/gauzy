jest.mock('@gauzy/core', () => ({
	assertCurrentUserBelongsToOrganization: jest.fn(async () => undefined),
	RequestContext: { currentUserId: jest.fn(() => 'user-caller') },
	UserService: class UserService {},
	UserOrganizationService: class UserOrganizationService {}
}));

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RolesEnum } from '@gauzy/contracts';
import * as core from '@gauzy/core';
import { AdminMembersService } from './admin-members.service';
import { AddOrganizationMemberDTO } from './dto/add-organization-member.dto';

const ACME = 'organization-acme';
const GLOBEX = 'organization-globex';
const MARIE = 'user-marie';
const manager = core.assertCurrentUserBelongsToOrganization as jest.Mock;

function build(callerRole: string, targetRole: string) {
	const users: Record<string, { id: string; tenantId: string; role: { name: string } }> = {
		'user-caller': { id: 'user-caller', tenantId: 'tenant-acme', role: { name: callerRole } },
		[MARIE]: { id: MARIE, tenantId: 'tenant-acme', role: { name: targetRole } }
	};
	const userService = {
		findOneByIdString: jest.fn(async (id: string) => {
			if (!users[id]) {
				throw new NotFoundException('The requested record was not found');
			}
			return users[id];
		})
	};
	const userOrganizationService = {
		addUserToOrganization: jest.fn(async (user: { id: string }, organizationId: string) => ({
			id: 'membership-1',
			userId: user.id,
			organizationId
		}))
	};
	const dataSource = { manager: { name: 'manager' } };
	const service = new AdminMembersService(
		dataSource as never,
		userService as never,
		userOrganizationService as never
	);
	return { service, userService, userOrganizationService, dataSource };
}

describe('AdminMembersService', () => {
	afterEach(() => {
		manager.mockReset();
		manager.mockResolvedValue(undefined);
	});

	it('adds an existing user of the tenant to the organization, through the core membership path', async () => {
		const { service, userOrganizationService, dataSource } = build(RolesEnum.MANAGER, RolesEnum.EMPLOYEE);

		const membership = await service.addExistingUser(ACME, MARIE);

		expect(manager).toHaveBeenCalledWith(dataSource.manager, ACME);
		expect(userOrganizationService.addUserToOrganization).toHaveBeenCalledWith(
			expect.objectContaining({ id: MARIE }),
			ACME
		);
		expect(membership).toEqual({ id: 'membership-1', userId: MARIE, organizationId: ACME });
	});

	it('refuses a user whose role is above the caller’s, and adds nothing', async () => {
		const { service, userOrganizationService } = build(RolesEnum.MANAGER, RolesEnum.ADMIN);

		await expect(service.addExistingUser(ACME, MARIE)).rejects.toBeInstanceOf(ForbiddenException);
		expect(userOrganizationService.addUserToOrganization).not.toHaveBeenCalled();
	});

	it('refuses an organization the caller does not reach before reading the user', async () => {
		const { service, userService, userOrganizationService } = build(RolesEnum.MANAGER, RolesEnum.EMPLOYEE);
		manager.mockRejectedValueOnce(new ForbiddenException('You are not a member of this organization'));

		await expect(service.addExistingUser(GLOBEX, MARIE)).rejects.toBeInstanceOf(ForbiddenException);
		expect(userService.findOneByIdString).not.toHaveBeenCalled();
		expect(userOrganizationService.addUserToOrganization).not.toHaveBeenCalled();
	});

	it('answers a user who is not one of the tenant as not found', async () => {
		const { service, userOrganizationService } = build(RolesEnum.ADMIN, RolesEnum.EMPLOYEE);

		await expect(service.addExistingUser(ACME, 'user-of-another-tenant')).rejects.toBeInstanceOf(NotFoundException);
		expect(userOrganizationService.addUserToOrganization).not.toHaveBeenCalled();
	});

	it('answers the membership of the organization asked for when a super admin is added to every organization', async () => {
		const { service, userOrganizationService } = build(RolesEnum.SUPER_ADMIN, RolesEnum.SUPER_ADMIN);
		userOrganizationService.addUserToOrganization.mockResolvedValueOnce([
			{ id: 'membership-globex', userId: MARIE, organizationId: GLOBEX },
			{ id: 'membership-acme', userId: MARIE, organizationId: ACME }
		] as never);

		const membership = await service.addExistingUser(ACME, MARIE);

		expect(membership).toEqual({ id: 'membership-acme', userId: MARIE, organizationId: ACME });
	});

	it('takes a user id and nothing else', async () => {
		const valid = plainToInstance(AddOrganizationMemberDTO, { userId: '11111111-1111-4111-8111-111111111111' });
		const invalid = plainToInstance(AddOrganizationMemberDTO, { userId: 'marie' });

		expect(await validate(valid)).toEqual([]);
		expect((await validate(invalid)).map((error) => error.property)).toEqual(['userId']);
	});
});
