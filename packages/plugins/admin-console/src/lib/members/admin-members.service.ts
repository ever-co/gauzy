import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { canInviteWithRole, ID, IUser, IUserOrganization } from '@gauzy/contracts';
import {
	assertCurrentUserBelongsToOrganization,
	RequestContext,
	UserOrganizationService,
	UserService
} from '@gauzy/core';

/**
 * Adds an existing user of the tenant to an organization, without an invitation, through the path an accepted
 * invitation takes: a membership, and no employee record.
 */
@Injectable()
export class AdminMembersService {
	constructor(
		@InjectDataSource() private readonly dataSource: DataSource,
		private readonly userService: UserService,
		private readonly userOrganizationService: UserOrganizationService
	) {}

	/**
	 * The caller reaches the organization as every organization route checks it: a tenant admin any organization of
	 * the tenant, anyone else only the organization of their token. They add only a user whose role they could invite,
	 * their own level or lower. An active membership already there is answered as it is.
	 *
	 * @param organizationId - The organization.
	 * @param userId - A user of the caller's tenant.
	 * @returns The user's membership of the organization.
	 * @throws ForbiddenException when the caller does not reach the organization, or the user's role is above theirs.
	 * @throws NotFoundException when the user is not one of the tenant.
	 */
	async addExistingUser(organizationId: ID, userId: ID): Promise<IUserOrganization> {
		await assertCurrentUserBelongsToOrganization(this.dataSource.manager, organizationId);

		const user = await this.userWithRole(userId);
		const caller = await this.userWithRole(RequestContext.currentUserId());
		if (!canInviteWithRole(caller?.role?.name, user.role?.name)) {
			throw new ForbiddenException('You cannot add a user whose role is above your own.');
		}

		const added = await this.userOrganizationService.addUserToOrganization(user, organizationId);
		return membershipOf(added, organizationId);
	}

	/**
	 * A user of the caller's tenant, with the role as stored.
	 *
	 * @param userId - The user.
	 */
	private async userWithRole(userId: ID): Promise<IUser> {
		return await this.userService.findOneByIdString(userId, { relations: { role: true } });
	}
}

/**
 * The membership of the organization among those added: a super admin is added to every organization of the tenant,
 * as an accepted invitation adds them.
 *
 * @param added - The membership, or the memberships, the core service answers.
 * @param organizationId - The organization asked for.
 */
function membershipOf(added: IUserOrganization | IUserOrganization[], organizationId: ID): IUserOrganization {
	if (!Array.isArray(added)) {
		return added;
	}
	return added.find((membership) => membership.organizationId === organizationId);
}
