import { IInvite, InviteStatusEnum } from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';

/** The fields of an invitation its reminder is decided on. */
export type IReminderCandidate = Pick<IInvite, 'createdAt' | 'expireDate' | 'status' | 'reminderSentAt' | 'code'>;

/**
 * The half of an invitation's life: halfway between when it was sent and when it lapses. A resend does not move the
 * expiry date, so the half stays where the first send put it. Null for an invitation that never lapses.
 *
 * @param invite - A stored invitation.
 */
export function halfLifeOf(invite: Pick<IInvite, 'createdAt' | 'expireDate'>): Date | null {
	const hasWindow = Boolean(invite.createdAt) && Boolean(invite.expireDate);
	if (!hasWindow) {
		return null;
	}
	const sentAt = new Date(invite.createdAt).getTime();
	const expiresAt = new Date(invite.expireDate).getTime();
	return new Date(sentAt + (expiresAt - sentAt) / 2);
}

/**
 * Whether an invitation gets its reminder now: it is still pending, has passed the half of its life without lapsing,
 * has had no reminder yet, and carries the code its email shows. An invitation that never lapses gets none.
 *
 * @param invite - A stored invitation.
 * @param now - The current time.
 */
export function isReminderDue(invite: IReminderCandidate, now: Date): boolean {
	const halfLife = halfLifeOf(invite);
	if (!halfLife) {
		return false;
	}

	const isPending = invite.status === InviteStatusEnum.INVITED;
	const hasNoReminder = !invite.reminderSentAt;
	const carriesCode = isNotEmpty(invite.code);
	const isPastHalfLife = halfLife.getTime() <= now.getTime();
	const isLapsed = new Date(invite.expireDate).getTime() <= now.getTime();

	const mayBeReminded = isPending && hasNoReminder && carriesCode;
	const isInSecondHalf = isPastHalfLife && !isLapsed;
	return mayBeReminded && isInSecondHalf;
}

/**
 * The time a reminder is claimed with, to the second: MySQL keeps a `datetime` to the second, and the claim is
 * released by matching it exactly.
 *
 * @param now - The current time.
 */
export function reminderClaimTime(now: Date): Date {
	const seconds = Math.floor(now.getTime() / 1000);
	return new Date(seconds * 1000);
}

/**
 * How long a server holds the claim on a reminder it is sending. A claim older than this was left by a server that
 * stopped before the email went out; the pass runs hourly, so the next pass takes it over and sends the reminder.
 */
export const REMINDER_CLAIM_LEASE_MS = 15 * 60_000;

/**
 * The time before which a claim on a reminder has lapsed.
 *
 * @param now - The current time.
 */
export function reminderClaimLapsedBefore(now: Date): Date {
	const claimedAt = reminderClaimTime(now);
	return new Date(claimedAt.getTime() - REMINDER_CLAIM_LEASE_MS);
}
