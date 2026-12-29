import { normalizeAccountDeletionEmail } from '../account-deletion/account-deletion-token';

/**
 * Whether two addresses are the same one, but for upper case and the spaces around it.
 *
 * A lookup by address must ask this again about what it found. With MySQL's usual collations `é` equals `e` and
 * invisible characters do not count, so `ann@éxample.com` also finds the account of `ann@example.com`: a mailbox that
 * somebody else can own.
 *
 * @param stored - The address of an account that was found.
 * @param given - The address it was looked up with.
 * @returns False when one of them is missing.
 */
export function isSameAddress(stored: string | null | undefined, given: string | null | undefined): boolean {
	const address = normalizeAccountDeletionEmail(given);
	if (!address) {
		return false;
	}
	return normalizeAccountDeletionEmail(stored) === address;
}

/**
 * The accounts whose stored address really is the given one (see {@link isSameAddress}).
 *
 * @param accounts - What a lookup by this address found, with the stored address loaded.
 * @param email - The address of the lookup.
 */
export function accountsOfAddress<T extends { email?: string | null }>(accounts: T[], email: string): T[] {
	return accounts.filter((account) => isSameAddress(account.email, email));
}
