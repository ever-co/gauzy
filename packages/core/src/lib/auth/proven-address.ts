import { IUser } from '@gauzy/contracts';

/** What `emailToken` starts with while the owner of the address has not confirmed it. The hash of a sent link follows. */
const AWAITING_OWNER_PREFIX = 'awaiting-owner:';

/**
 * Whether the address is confirmed for the account's own workspace only, and its owner has yet to confirm it.
 *
 * An accepted invitation confirms the address for the workspace that sent it. It does not say who accepted: the link is
 * also shown to the person who sent the invitation. The same holds after somebody else set the account's password.
 *
 * @param user - The account.
 * @returns Whether the owner's own confirmation is outstanding.
 */
export function awaitsOwnerConfirmation(user: Pick<IUser, 'emailToken'> | null | undefined): boolean {
	return !!user?.emailToken?.startsWith(AWAITING_OWNER_PREFIX);
}

/**
 * The `emailToken` of an account whose owner has yet to confirm the address.
 *
 * @param linkHash - The hash of the confirmation link sent to them, if one was sent.
 * @returns The value to store.
 */
export function awaitingOwnerToken(linkHash = ''): string {
	return `${AWAITING_OWNER_PREFIX}${linkHash}`;
}

/**
 * The hash of the confirmation link last sent to the account.
 *
 * @param user - The account.
 * @returns The hash, empty when no link is outstanding.
 */
export function confirmationLinkHashOf(user: Pick<IUser, 'emailToken'>): string {
	if (awaitsOwnerConfirmation(user)) {
		return user.emailToken.slice(AWAITING_OWNER_PREFIX.length);
	}
	return user.emailToken ?? '';
}

/**
 * Whether the user has proved they hold their CURRENT e-mail address.
 *
 * A user sets their own address through `PUT /user/:id` (an admin, any user's of their tenant), and the new address is
 * stored unconfirmed: `emailVerifiedAt` is cleared with it (UserService.moveToUnconfirmedAddress). An accepted
 * invitation, or a password somebody else set, leaves the owner's confirmation outstanding
 * (see {@link awaitsOwnerConfirmation}): the account works in its workspace as before. The confirmation link or code, or
 * a password reset by e-mail, completes it.
 * So anything found by the caller's address alone (the other accounts that share it, the invitations sent to it, the
 * customer it pays as) is theirs only once this holds; until then, anyone could type another person's address into a
 * profile they control, or invite it into a workspace of their own.
 *
 * @param user - The authenticated caller, as loaded for this request.
 * @returns Whether the caller's address is confirmed by its owner.
 */
export function holdsProvenAddress(
	user: Pick<IUser, 'emailVerifiedAt' | 'emailToken'> | null | undefined
): boolean {
	return !!user?.emailVerifiedAt && !awaitsOwnerConfirmation(user);
}
