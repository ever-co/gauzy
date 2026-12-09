import {
	generateRandomToken,
	hashRandomToken,
	isRandomTokenShaped,
	randomTokenHashesMatch
} from '../core/util/hashed-token';

/** What a report link's token starts with, so that a leaked one is recognisable in logs and by secret scanners. */
export const SAVED_REPORT_TOKEN_PREFIX = 'gsr_';

/** @returns A new plain token for a report link. */
export function generateSavedReportToken(): string {
	return generateRandomToken(SAVED_REPORT_TOKEN_PREFIX);
}

/**
 * Whether a value has the shape of a link token at all: anything else is answered without reading the database.
 *
 * @param value What the link carried.
 */
export function isWellFormedSavedReportToken(value: unknown): value is string {
	return isRandomTokenShaped(value, SAVED_REPORT_TOKEN_PREFIX);
}

/**
 * The digest stored in place of the token. A plain SHA-256 is enough: the input is 256 random bits, so there is nothing
 * to guess and no reason for a slow hash at every opening of the link.
 *
 * @param token The plain token.
 * @returns The hex digest (64 characters).
 */
export function hashSavedReportToken(token: string): string {
	return hashRandomToken(token);
}

/**
 * Compares two digests in constant time, so the answer time does not tell how much of a guess matched.
 *
 * @param stored The digest read from the database.
 * @param presented The digest of the token the link carried.
 */
export function savedReportTokenHashesMatch(stored: string | null | undefined, presented: string): boolean {
	return randomTokenHashesMatch(stored, presented);
}
