import { createHmac } from 'node:crypto';
import { environment } from '@gauzy/config';
import { IUser } from '@gauzy/contracts';

/**
 * Names the password an account had when a workspace sign-in token was issued for it, without telling it. The token
 * opens the workspace for a day and as often as it is presented, so it stops working once the password changes: a
 * person who resets a password someone else knew closes that way in too.
 *
 * @param user - The account, as stored.
 * @returns The fingerprint, or undefined for a row read without its password or where there is nothing to sign with.
 */
export function passwordFingerprintOf(user: Pick<IUser, 'id' | 'hash'>): string | undefined {
	const secret = environment.JWT_SECRET;
	if (user.hash === undefined || !secret) {
		return undefined;
	}
	const message = JSON.stringify(['workspace-signin-password', user.id, user.hash ?? '']);
	return createHmac('sha256', secret).update(message).digest('base64url');
}

/**
 * Whether the account still has the password it had when the token was issued. A token without a fingerprint was
 * issued before tokens carried one: it is accepted until it expires.
 *
 * @param fingerprint - What the token carries.
 * @param user - The account the token opens, as stored now.
 */
export function isIssuedForCurrentPassword(fingerprint: string | undefined, user: Pick<IUser, 'id' | 'hash'>): boolean {
	const current = passwordFingerprintOf(user);
	if (!fingerprint || !current) {
		return true;
	}
	return fingerprint === current;
}
