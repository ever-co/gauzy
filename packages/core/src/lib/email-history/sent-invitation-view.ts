import { IEmailHistory, IInvite, InviteStatusEnum } from '@gauzy/contracts';
import { mayIssueInviteRole } from '../invite/invite-role-issuer';

/** The part of an invitation that decides who may read the email it was sent in. */
export type SentInvitation = Pick<IInvite, 'status' | 'token' | 'code' | 'role'>;

/** What deciding on an invitation email needs to know about the caller. */
export interface ISentInvitationReader {
	callerRole: string | null | undefined;
	/** Whether the caller may issue invitations at all (ORG_INVITE_EDIT). */
	mayIssueInvites: boolean;
}

/**
 * The sent emails as the caller may read them: an invitation the caller could not have issued stays listed without its
 * body, which holds the link and the code that accept it. The rule is the one the list of invitations applies to the
 * token (`withholdTokensNotIssuable`).
 *
 * An email whose body is withheld is answered as a copy: the row itself may still be saved by whoever read it.
 *
 * @param emails - The sent emails.
 * @param invitations - The invitations sent to the addresses of those emails, with their role.
 * @param reader - The caller.
 */
export function withholdInvitationsNotIssuable<T extends Pick<IEmailHistory, 'content'>>(
	emails: T[],
	invitations: SentInvitation[],
	{ callerRole, mayIssueInvites }: ISentInvitationReader
): T[] {
	const withheld = invitations.filter((invitation) => {
		const isOpen = invitation.status !== InviteStatusEnum.ACCEPTED;
		const mayHold = mayIssueInvites && mayIssueInviteRole(callerRole, invitation.role?.name);
		return isOpen && !mayHold;
	});

	return emails.map((email) => {
		const isWithheld = withheld.some((invitation) => carriesCredentialOf(email.content, invitation));
		return isWithheld ? withoutBody(email) : email;
	});
}

function carriesCredentialOf(content: string | null | undefined, invitation: SentInvitation): boolean {
	const credentials = [invitation.token, invitation.code].filter(Boolean);
	return credentials.some((credential) => !!content?.includes(credential));
}

function withoutBody<T extends Pick<IEmailHistory, 'content'>>(email: T): T {
	const copy = Object.create(Object.getPrototypeOf(email));
	return Object.assign(copy, email, { content: null });
}
