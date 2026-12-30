import { createHmac, timingSafeEqual } from 'node:crypto';
import { environment } from '@gauzy/config';
import { ID, IUser } from '@gauzy/contracts';
import { normalizeEmailAddress } from '../../user/email-change.util';
import { currentRequestSessionClaims, keepSessionForRequest, sessionForMint } from './user-session-claims';

/**
 * What a session carries once the person who opened it proved they hold the account's address: the sign-in code sent
 * there, a provider that verified it, or a switch from another account of theirs with a confirmed address.
 *
 * It names the user, the session and the address, so it says nothing for another session, or once the account moved to
 * another address. It is signed on its own because a refresh reads the session of a bearer token nobody verified.
 *
 * @param userId - The user the session belongs to.
 * @param sessionId - The session.
 * @param email - The address they proved.
 * @returns The proof, or null where there is nothing to sign with.
 */
function addressProofOf(userId: ID, sessionId: string, email: string): string | null {
	const address = normalizeEmailAddress(email);
	const secret = environment.JWT_SECRET;
	if (!userId || !sessionId || !address || !secret) {
		return null;
	}
	const message = JSON.stringify(['session-address-proof', userId, sessionId, address]);
	return createHmac('sha256', secret).update(message).digest('base64url');
}

/**
 * Makes the tokens this request mints next for `user` carry the proof that they hold their address.
 *
 * @param user - The account the session is for.
 */
export function proveAddressForSession(user: Pick<IUser, 'id' | 'email'>): void {
	const { claims, inherited } = sessionForMint(user.id);
	const addressProof = addressProofOf(user.id, claims.sessionId, user.email);
	if (addressProof) {
		keepSessionForRequest(user.id, { ...claims, addressProof }, inherited);
	}
}

/**
 * Whether the session of the current request was opened by someone who proved they hold the account's CURRENT address.
 *
 * @param user - The authenticated caller, as loaded for this request.
 * @returns Whether the session carries that proof.
 */
export function sessionProvesAddress(user: Pick<IUser, 'id' | 'email'> | null | undefined): boolean {
	const claims = currentRequestSessionClaims();
	if (!user || !claims?.addressProof) {
		return false;
	}
	const expected = addressProofOf(user.id, claims.sessionId, user.email);
	if (!expected) {
		return false;
	}
	const expectedBytes = Buffer.from(expected);
	const givenBytes = Buffer.from(claims.addressProof);
	return expectedBytes.length === givenBytes.length && timingSafeEqual(expectedBytes, givenBytes);
}
