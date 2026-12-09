// cspell:ignore gzcwh gzcws
import { constantTimeEqual, generateRandomToken, hashRandomToken, isRandomTokenShaped } from '@gauzy/core';

/** The prefix of a webhook URL secret: recognisable to secret scanners, and checked before any lookup. */
export const CHAT_WEBHOOK_TOKEN_PREFIX = 'gzcwh_';

/** The prefix of an interaction signing secret. */
const SIGNING_SECRET_PREFIX = 'gzcws_';

/** A new URL secret (256 random bits). Shown once; only its hash is stored. */
export function newWebhookToken(): string {
	return generateRandomToken(CHAT_WEBHOOK_TOKEN_PREFIX);
}

/** Whether a path segment can be a URL secret at all (anything else answers 404 without a lookup). */
export function isWebhookTokenShaped(value: unknown): value is string {
	return isRandomTokenShaped(value, CHAT_WEBHOOK_TOKEN_PREFIX);
}

/** The stored form of a URL secret: its SHA-256, lower-case hex (the lookup key, unique). */
export function webhookTokenHash(token: string): string {
	return hashRandomToken(token);
}

/** The last characters of a URL secret, kept so a manager can tell two webhooks apart. */
export function webhookTokenHint(token: string): string {
	return token.slice(-4);
}

/** A new signing secret for interaction callbacks (256 random bits, base64url). Shown once; stored sealed. */
export function newSigningSecret(): string {
	return generateRandomToken(SIGNING_SECRET_PREFIX);
}

/** Constant-time comparison of two hex digests (equal length or not equal). */
export function sameDigest(a: string, b: string): boolean {
	const left = String(a ?? '');
	const right = String(b ?? '');
	return constantTimeEqual(left, right);
}
