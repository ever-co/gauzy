import { ID } from './base-entity.model';
import { UserTypeEnum } from './advanced-access.model';

/**
 * What the users page shows about how a person signs in and where their account came from, beside the user itself.
 *
 * A user list route answers them only when the caller asks (`includeSignInFacts=true`), holds `ORG_USERS_VIEW` and a
 * source is bound under `USER_SIGN_IN_FACTS`; otherwise every list answers exactly as it always has. The facts are
 * attached to the users the route already answers, so they reach no one who could not see those users before.
 */
export const USER_SIGN_IN_FACTS = 'USER_SIGN_IN_FACTS';

/** The invitation a user joined through: the first one they accepted that the caller may see. */
export interface IUserInvitationOrigin {
	inviteId: ID;
	/** The user who sent it. */
	invitedByUserId: ID | null;
	/** The inviter's first and last name; null when the inviter is not readable or has no name. */
	invitedByName: string | null;
	/** The organization the invitation was for. */
	organizationId: ID | null;
	/** When the invitation was sent. */
	invitedAt: Date | null;
}

/** The sign-in facts of one user. */
export interface IUserSignInFacts {
	userId: ID;
	/** The user's last sign-in; null when they never signed in. */
	lastLoginAt: Date | null;
	userType: UserTypeEnum;
	/** Null when the user did not join through an invitation the caller may see. */
	invitation: IUserInvitationOrigin | null;
}

/** The query flag a user list route reads to answer the facts. */
export interface IUserSignInFactsQuery {
	includeSignInFacts?: boolean | string;
}

/** A user of a list, with its facts when they were asked for and answered. */
export interface IUserWithSignInFacts {
	signInFacts?: IUserSignInFacts;
}

/** Answers the sign-in facts of users, bound under {@link USER_SIGN_IN_FACTS}. */
export interface IUserSignInFactsSource {
	/**
	 * @param userIds The users of a list the caller already reads.
	 * @returns The facts of those the caller may see, in any order; a user it may not see is left out.
	 */
	factsFor(userIds: ID[]): Promise<IUserSignInFacts[]>;
}
