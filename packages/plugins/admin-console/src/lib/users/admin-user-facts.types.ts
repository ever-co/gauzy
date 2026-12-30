import { ID } from '@gauzy/contracts';

/** A user as the sign-in facts read them: a name and the last sign-in, nothing else of the row. */
export interface IAdminFactsUser {
	id: ID;
	firstName?: string | null;
	lastName?: string | null;
	lastLoginAt?: Date | string | null;
}

/** An accepted invitation as the sign-in facts read it: who sent it, for which organization, and when. */
export interface IAdminAcceptedInvite {
	id: ID;
	userId: ID;
	invitedByUserId?: ID | null;
	organizationId?: ID | null;
	createdAt?: Date | string | null;
}

/**
 * The reads the sign-in facts are made of. Each one goes through the core service of its table, so it is scoped to
 * the caller's tenant, and to the organization of their token when they are not a tenant administrator, exactly as
 * that service scopes every other read.
 */
export interface IAdminUserFactsReader {
	/** The users among the ids the caller may read. */
	usersByIds(ids: ID[]): Promise<IAdminFactsUser[]>;
	/** The users among the ids whose employee is an agent. */
	agentUserIds(userIds: ID[]): Promise<ID[]>;
	/** The accepted invitations of the users, each user's oldest first. */
	acceptedInvites(userIds: ID[]): Promise<IAdminAcceptedInvite[]>;
}
