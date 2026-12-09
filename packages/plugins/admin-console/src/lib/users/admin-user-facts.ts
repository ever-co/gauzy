import { ID, IUserInvitationOrigin, IUserSignInFacts, UserTypeEnum } from '@gauzy/contracts';
import { IAdminAcceptedInvite, IAdminFactsUser } from './admin-user-facts.types';

/** What the facts of the users of one list are made of. */
export interface IAdminUserFactsInputs {
	/** The listed users and their inviters, by id. */
	people: ReadonlyMap<ID, IAdminFactsUser>;
	/** The users whose employee is an agent. */
	agentUserIds: ReadonlySet<ID>;
	/** The first accepted invitation of each user. */
	firstInvites: ReadonlyMap<ID, IAdminAcceptedInvite>;
}

function dateOrNull(value?: Date | string | null): Date | null {
	if (!value) {
		return null;
	}
	return new Date(value);
}

function timeOf(invite: IAdminAcceptedInvite): number {
	return new Date(invite.createdAt ?? 0).getTime();
}

function isId(id: ID | null | undefined): id is ID {
	return Boolean(id);
}

function inviterOf(
	invite: IAdminAcceptedInvite,
	people: ReadonlyMap<ID, IAdminFactsUser>
): IAdminFactsUser | undefined {
	if (!isId(invite.invitedByUserId)) {
		return undefined;
	}
	return people.get(invite.invitedByUserId);
}

/**
 * @param user A user, when readable.
 * @returns Their first and last name, or null when there is neither.
 */
export function displayNameOf(user?: IAdminFactsUser): string | null {
	const parts = [user?.firstName, user?.lastName].filter((part) => Boolean(part));
	if (parts.length === 0) {
		return null;
	}
	return parts.join(' ');
}

/**
 * The invitation each user joined through: the first one they accepted, whatever order the rows came in.
 *
 * @param invites Accepted invitations.
 * @returns The oldest one per user.
 */
export function firstInvitesByUser(invites: IAdminAcceptedInvite[]): Map<ID, IAdminAcceptedInvite> {
	const first = new Map<ID, IAdminAcceptedInvite>();
	for (const invite of invites) {
		const kept = first.get(invite.userId);
		const isFirstSoFar = !kept || timeOf(invite) < timeOf(kept);
		if (isFirstSoFar) {
			first.set(invite.userId, invite);
		}
	}
	return first;
}

/**
 * @param userIds The listed users.
 * @param firstInvites Their first accepted invitations.
 * @returns The listed users and their inviters, each once.
 */
export function peopleToRead(userIds: ID[], firstInvites: ReadonlyMap<ID, IAdminAcceptedInvite>): ID[] {
	const inviters = [...firstInvites.values()].map((invite) => invite.invitedByUserId).filter(isId);
	return [...new Set([...userIds, ...inviters])];
}

/**
 * A user's type as the platform knows it today: the user of an agent employee is an agent, every other user is
 * internal. Portal users are told apart by the user state of the access control feature once it stores them.
 *
 * @param userId The user.
 * @param agentUserIds The users whose employee is an agent.
 */
export function userTypeOf(userId: ID, agentUserIds: ReadonlySet<ID>): UserTypeEnum {
	if (agentUserIds.has(userId)) {
		return UserTypeEnum.AGENT;
	}
	return UserTypeEnum.INTERNAL;
}

/**
 * @param invite The invitation a user joined through.
 * @param people The readable users, inviters included, by id.
 */
export function invitationOriginOf(
	invite: IAdminAcceptedInvite,
	people: ReadonlyMap<ID, IAdminFactsUser>
): IUserInvitationOrigin {
	return {
		inviteId: invite.id,
		invitedByUserId: invite.invitedByUserId ?? null,
		invitedByName: displayNameOf(inviterOf(invite, people)),
		organizationId: invite.organizationId ?? null,
		invitedAt: dateOrNull(invite.createdAt)
	};
}

/**
 * The sign-in facts of one readable user: the last sign-in, the user type and the invitation they joined through.
 *
 * @param user The user.
 * @param inputs What the facts of the list are made of.
 */
export function signInFactsOf(user: IAdminFactsUser, inputs: IAdminUserFactsInputs): IUserSignInFacts {
	const invite = inputs.firstInvites.get(user.id);
	let invitation: IUserInvitationOrigin | null = null;
	if (invite) {
		invitation = invitationOriginOf(invite, inputs.people);
	}
	return {
		userId: user.id,
		lastLoginAt: dateOrNull(user.lastLoginAt),
		userType: userTypeOf(user.id, inputs.agentUserIds),
		invitation
	};
}
