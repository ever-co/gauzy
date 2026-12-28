import { errorCodeOf, isAnswered } from './refusal';

/** A random identifier. `randomUUID` exists only on a secure page, and an installation may be opened without one. */
function randomKey(): string {
	const crypto = globalThis.crypto;
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
	return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join(
		''
	);
}

/**
 * The `Idempotency-Key` of a change that must happen once: starting a billing run, or moving to another
 * plan.
 *
 * When the answer is lost, the same change is sent again under the same key, and the API answers with what it already
 * did. Any other change gets a key of its own, and so does the next attempt after the API refused one: under the old
 * key it would only repeat its refusal.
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

	/** The change was made. The same one asked for again is another change: a run may bill the next period. */
	done(): void {
		this.key = null;
	}

	failed(error: unknown): void {
		if (isAnswered(error) && errorCodeOf(error) !== 'IDEMPOTENCY_IN_PROGRESS') this.key = null;
	}
}
