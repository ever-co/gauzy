import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { EmployeeKindEnum, ID, IInvite, IUser } from '@gauzy/contracts';
import { EmployeeService, InviteService, UserService } from '@gauzy/core';
import { IAdminAcceptedInvite, IAdminFactsUser, IAdminUserFactsReader } from './admin-user-facts.types';

function toFactsUser(user: IUser): IAdminFactsUser {
	return { id: user.id, firstName: user.firstName, lastName: user.lastName, lastLoginAt: user.lastLoginAt };
}

function toAcceptedInvite(invite: IInvite): IAdminAcceptedInvite {
	return {
		id: invite.id,
		userId: invite.userId,
		invitedByUserId: invite.invitedByUserId,
		organizationId: invite.organizationId,
		createdAt: invite.createdAt
	};
}

/**
 * The reads of the sign-in facts, through the core services of the user, employee and invitation tables: each read
 * is scoped to the caller's tenant, and the employee and invitation reads to the organization of the caller's token
 * when they are not a tenant administrator, as those services scope every read. The invitations are the ones the
 * invitation list shows the caller. Only the columns the facts show are selected from users: no credential column of
 * a user is read.
 */
@Injectable()
export class AdminUserFactsReader implements IAdminUserFactsReader {
	constructor(
		private readonly userService: UserService,
		private readonly employeeService: EmployeeService,
		private readonly inviteService: InviteService
	) {}

	async usersByIds(ids: ID[]): Promise<IAdminFactsUser[]> {
		const users = await this.userService.find({
			where: { id: In(ids) },
			select: { id: true, firstName: true, lastName: true, lastLoginAt: true }
		});
		return users.map(toFactsUser);
	}

	/**
	 * Whole rows of the agent employees only: on MikroORM `userId` mirrors the `user` relation (`persist: false`) and
	 * is filled only when the row is selected, never when a load names it in its fields.
	 *
	 * Retired (soft-deleted) agent employees are read too: their account stays an agent account, as the user
	 * statistics count it (`UserService.countAgentUsers`).
	 */
	async agentUserIds(userIds: ID[]): Promise<ID[]> {
		const agents = await this.employeeService.find({
			where: { userId: In(userIds), kind: EmployeeKindEnum.AGENT },
			withDeleted: true
		});
		return agents.map((employee) => employee.userId);
	}

	async acceptedInvites(userIds: ID[]): Promise<IAdminAcceptedInvite[]> {
		const invites = await this.inviteService.findAcceptedInvitationsInReach(userIds);
		return invites.map(toAcceptedInvite);
	}
}
