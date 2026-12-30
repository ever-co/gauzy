import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { EmployeeKindEnum, ID, IInvite, IUser } from '@gauzy/contracts';
import { EmployeeService, InviteService, UserService } from '@gauzy/core';
import { chunks } from '@gauzy/utils';
import { IAdminAcceptedInvite, IAdminFactsUser, IAdminUserFactsReader } from './admin-user-facts.types';

/** The most ids one read names: a user list without paging can hold more than a database takes in one query. */
export const FACTS_READ_CHUNK_SIZE = 500;

/** The rows of every chunk of the ids, read one chunk after the other and joined in that order. */
async function readInChunks<T>(ids: ID[], read: (chunk: ID[]) => Promise<T[]>): Promise<T[]> {
	const rows: T[][] = [];
	for (const chunk of chunks(ids, FACTS_READ_CHUNK_SIZE)) {
		rows.push(await read(chunk));
	}
	return rows.flat();
}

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
 *
 * Each read names its ids a chunk at a time, since a database limits the parameters of one query.
 */
@Injectable()
export class AdminUserFactsReader implements IAdminUserFactsReader {
	constructor(
		private readonly userService: UserService,
		private readonly employeeService: EmployeeService,
		private readonly inviteService: InviteService
	) {}

	async usersByIds(ids: ID[]): Promise<IAdminFactsUser[]> {
		const users = await readInChunks(ids, (chunk) =>
			this.userService.find({
				where: { id: In(chunk) },
				select: { id: true, firstName: true, lastName: true, lastLoginAt: true }
			})
		);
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
		const agents = await readInChunks(userIds, (chunk) =>
			this.employeeService.find({
				where: { userId: In(chunk), kind: EmployeeKindEnum.AGENT },
				withDeleted: true
			})
		);
		return agents.map((employee) => employee.userId);
	}

	async acceptedInvites(userIds: ID[]): Promise<IAdminAcceptedInvite[]> {
		const invites = await readInChunks(userIds, (chunk) =>
			this.inviteService.findAcceptedInvitationsInReach(chunk)
		);
		return invites.map(toAcceptedInvite);
	}
}
