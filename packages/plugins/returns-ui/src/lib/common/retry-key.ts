import { errorCodeOf, isUncertain } from './returns-refusal';

/** A random identifier. `randomUUID` exists only on a secure page, and an installation may be opened without one. */
function randomKey(): string {
	const crypto = globalThis.crypto;
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join(
		''
	);
}

/**
 * The `Idempotency-Key` of a change that must happen once: receiving goods, or giving money back.
 *
 * When the answer is lost, the same change is sent again under the same key, and the API answers with what it already
 * did. So it is when the API failed on the way: under a new key it could give the money back a second time. Any other
 * change gets a key of its own, and so does the next attempt after the API refused one: under the old key it would only
 * repeat its refusal.
 */
export class RetryKey {
	private key: string | null = null;
	private sent = '';

	for(change: unknown): string {
		const asked = JSON.stringify(change);
		if (!this.key || asked !== this.sent) {
			this.key = randomKey();
			this.sent = asked;
		}
		return this.key;
	}

	failed(error: unknown): void {
		if (!isUncertain(error) && errorCodeOf(error) !== 'IDEMPOTENCY_IN_PROGRESS') this.key = null;
	}
}
