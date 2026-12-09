import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256 bits from the CSPRNG: nothing to guess. */
export const RANDOM_TOKEN_BYTES = 32;

/** The length of those bytes in base64url, without padding. */
const SECRET_LENGTH = 43;

/** The characters of base64url, without padding. */
const BASE64URL_CHARACTERS = /^[A-Za-z0-9_-]+$/;

/**
 * A new plain token: the prefix, then 256 random bits in base64url. Shown once; when it is a lookup key, only its hash
 * ({@link hashRandomToken}) is stored.
 *
 * @param prefix What the token starts with, so that a leaked one is recognizable in logs and by secret scanners.
 */
export function generateRandomToken(prefix: string): string {
	return `${prefix}${randomBytes(RANDOM_TOKEN_BYTES).toString('base64url')}`;
}

/**
 * Whether a value has the shape of a token with this prefix at all (the prefix and 43 base64url characters): anything
 * else is answered without reading the database.
 *
 * @param value What the request carried.
 * @param prefix The prefix the token was generated with.
 */
export function isRandomTokenShaped(value: unknown, prefix: string): value is string {
	if (typeof value !== 'string') {
		return false;
	}
	if (!value.startsWith(prefix)) {
		return false;
	}
	const secret = value.slice(prefix.length);
	if (secret.length !== SECRET_LENGTH) {
		return false;
	}
	return BASE64URL_CHARACTERS.test(secret);
}

/**
 * The digest stored in place of the token: its SHA-256, lower-case hex (64 characters), which is also the lookup key. A
 * plain SHA-256 is enough: the input is 256 random bits, so there is nothing to guess and no reason for a slow hash at
 * every presentation of the token.
 *
 * @param token The plain token.
 */
export function hashRandomToken(token: string): string {
	return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Compares two strings in constant time, so the answer time does not tell how much of a guess matched. Strings of
 * different lengths are not equal.
 *
 * @param left One string, compared as UTF-8 bytes.
 * @param right The other string.
 */
export function constantTimeEqual(left: string, right: string): boolean {
	const leftBytes = Buffer.from(left, 'utf8');
	const rightBytes = Buffer.from(right, 'utf8');
	if (leftBytes.length !== rightBytes.length) {
		return false;
	}
	return timingSafeEqual(leftBytes, rightBytes);
}

/**
 * Whether the digest of a presented token is the stored one, compared in constant time. Without a stored digest,
 * nothing matches.
 *
 * @param stored The digest read from the database.
 * @param presented The digest of the token the request carried.
 */
export function randomTokenHashesMatch(stored: string | null | undefined, presented: string): boolean {
	if (!stored) {
		return false;
	}
	return constantTimeEqual(stored, presented);
}
