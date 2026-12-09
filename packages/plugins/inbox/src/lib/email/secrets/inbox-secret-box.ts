import { ISecretBoxScheme, SecretBox, SecretBoxError, sealedSecretSource } from '@gauzy/core';

type Env = Record<string, string | undefined>;

/** What a stored secret is for. Bound into the ciphertext, so one cannot be read as another. */
export type InboxSecretPurpose = 'provider_config';

/**
 * Where the encryption key comes from: `k` = `ENCRYPTION_KEY`, `j` = a key derived from `JWT_SECRET` (only when
 * `ENCRYPTION_KEY` is unset and `JWT_SECRET` is not a published default).
 */
export type InboxKeySource = 'k' | 'j';

/** Why secrets cannot be stored safely, or `null` when they can. */
export type InboxKeyProblem =
	'encryption_key_malformed' | 'encryption_key_default' | 'no_secret' | 'jwt_secret_default';

/** A secret that cannot be stored or read. Never carries key material, a secret or a ciphertext. */
export class InboxSecretError extends Error {
	constructor(readonly code: InboxKeyProblem | 'malformed' | 'material_missing' | 'unreadable') {
		super(InboxSecretError.describe(code));
		this.name = 'InboxSecretError';
	}

	private static describe(code: InboxSecretError['code']): string {
		switch (code) {
			case 'encryption_key_malformed':
				return 'ENCRYPTION_KEY is set but is not a base64-encoded 32-byte key; provider credentials cannot be stored. Generate one with `openssl rand -base64 32`.';
			case 'encryption_key_default':
				return 'ENCRYPTION_KEY is a value published in the Gauzy repository; provider credentials cannot be stored safely.';
			case 'no_secret':
				return 'Set ENCRYPTION_KEY (a base64-encoded 32-byte key) on the API before adding an email provider account: its credentials are stored encrypted.';
			case 'jwt_secret_default':
				return 'ENCRYPTION_KEY is unset and JWT_SECRET is a value published in the Gauzy repository; set ENCRYPTION_KEY before adding an email provider account.';
			default:
				return `A stored email provider credential cannot be read (${code}).`;
		}
	}
}

/** The stored prefix and key derivation of provider credentials: changing either makes stored ones unreadable. */
const INBOX_SECRET_SCHEME: ISecretBoxScheme = {
	prefix: 'ib1',
	salt: 'gauzy-inbox',
	info: 'gauzy-inbox-secret-v1'
};

/** The Inbox error for a failure of the core box, with the same code. */
function inboxSecretErrorOf(error: unknown): InboxSecretError {
	if (error instanceof SecretBoxError) {
		return new InboxSecretError(error.code);
	}
	return new InboxSecretError('unreadable');
}

/**
 * Encrypts email provider credentials for storage (AES-256-GCM): the scheme of the Ever Works integration's
 * `EverWorksSecretBox`, with its own key derivation, so a value of one can never be read as the other.
 *
 * - The key is `ENCRYPTION_KEY` (a base64 32-byte key). A malformed or published value is refused rather than
 *   replaced. Only when it is unset, a key derived (HKDF-SHA256) from a `JWT_SECRET` that is not a published
 *   default is used; with neither, nothing is stored. Never a random per-process key: a stored credential must
 *   survive a restart.
 * - The ciphertext is bound to its purpose and to its row (`aad`), so a stored value cannot be moved to another
 *   column or another tenant's row and still decrypt.
 * - The stored form records the key source (`ib1:<k|j>:<iv>:<tag>:<ciphertext>`, base64url), so a value stored
 *   under `JWT_SECRET` can still be read after `ENCRYPTION_KEY` is set.
 *
 * Plaintext secrets are never logged and never returned by any route.
 */
export class InboxSecretBox {
	private readonly box: SecretBox;

	constructor(env: Env = process.env) {
		this.box = new SecretBox(INBOX_SECRET_SCHEME, env);
	}

	/** Why secrets cannot be stored with the secrets of this process, or `null`. */
	problem(): InboxKeyProblem | null {
		return this.box.problem();
	}

	/** Whether secrets can be stored now. */
	usable(): boolean {
		return this.box.usable();
	}

	private static aad(purpose: InboxSecretPurpose, rowId: string): string {
		return `inbox:${purpose}:${rowId}`;
	}

	/** Encrypts `plain` for the given purpose and row. */
	seal(plain: string, purpose: InboxSecretPurpose, rowId: string): string {
		const problem = this.problem();
		if (problem) throw new InboxSecretError(problem);
		return this.box.seal(plain, InboxSecretBox.aad(purpose, rowId));
	}

	/** The source a stored value was encrypted with, or `null` when it is not one of ours. */
	static sourceOf(blob: string | null | undefined): InboxKeySource | null {
		return sealedSecretSource(blob, INBOX_SECRET_SCHEME.prefix);
	}

	/** Decrypts a stored value. Throws {@link InboxSecretError} (fails closed) when it cannot. */
	open(blob: string, purpose: InboxSecretPurpose, rowId: string): string {
		try {
			return this.box.open(blob, InboxSecretBox.aad(purpose, rowId));
		} catch (error) {
			throw inboxSecretErrorOf(error);
		}
	}
}
