import { ISecretBoxScheme, SecretBox } from '@gauzy/core';

type Env = Record<string, string | undefined>;

/** Why signing secrets cannot be stored, or what went wrong reading one. Never carries key material or a secret. */
export type ChatWebhookSecretProblem = 'encryption_key_malformed' | 'encryption_key_default' | 'no_secret' | 'jwt_secret_default' | 'unreadable';

export class ChatWebhookSecretError extends Error {
	constructor(readonly code: ChatWebhookSecretProblem) {
		super(ChatWebhookSecretError.describe(code));
		this.name = 'ChatWebhookSecretError';
	}

	private static describe(code: ChatWebhookSecretProblem): string {
		switch (code) {
			case 'encryption_key_malformed':
				return 'ENCRYPTION_KEY is set but is not a base64-encoded 32-byte key; webhook signing secrets cannot be stored.';
			case 'encryption_key_default':
				return 'ENCRYPTION_KEY is a value published in the Gauzy repository; webhook signing secrets cannot be stored safely.';
			case 'no_secret':
				return 'Set ENCRYPTION_KEY (a base64-encoded 32-byte key) on the API before giving a webhook an interaction URL: its signing secret is stored encrypted.';
			case 'jwt_secret_default':
				return 'ENCRYPTION_KEY is unset and JWT_SECRET is a value published in the Gauzy repository; set ENCRYPTION_KEY before giving a webhook an interaction URL.';
			default:
				return 'The signing secret of this webhook cannot be read; rotate it.';
		}
	}
}

/** The stored prefix and key derivation of webhook signing secrets: changing either makes stored ones unreadable. */
const CHAT_WEBHOOK_SECRET_SCHEME: ISecretBoxScheme = {
	prefix: 'cw1',
	salt: 'gauzy-chat-webhook',
	info: 'gauzy-chat-webhook-signing-v1'
};

/**
 * Seals the signing secrets of chat webhooks for storage (AES-256-GCM). The platform signs every interaction
 * callback with the secret, so it must read it back: it is encrypted rather than hashed, and a copy of the database
 * alone cannot sign.
 *
 * - The key is derived (HKDF-SHA256) from `ENCRYPTION_KEY` (a base64 32-byte key); a malformed or published value is
 *   refused. Only when it is unset, from a `JWT_SECRET` that is not a published default. Never a random per-process
 *   key: a stored secret must survive a restart.
 * - The ciphertext is bound to its webhook row (`aad`), so it cannot be moved to another row and still open.
 * - The stored form names its key source (`cw1:<k|j>:<iv>:<tag>:<ciphertext>`, base64url), so a secret sealed under
 *   `JWT_SECRET` still opens after `ENCRYPTION_KEY` is set.
 */
export class ChatWebhookSecretBox {
	private readonly box: SecretBox;

	constructor(env: Env = process.env) {
		this.box = new SecretBox(CHAT_WEBHOOK_SECRET_SCHEME, env);
	}

	/** Why secrets cannot be sealed with this process's keys, or null. */
	problem(): Exclude<ChatWebhookSecretProblem, 'unreadable'> | null {
		return this.box.problem();
	}

	usable(): boolean {
		return this.box.usable();
	}

	/** Seals a secret for one webhook row. @throws ChatWebhookSecretError when no key is usable. */
	seal(plain: string, webhookId: string): string {
		const problem = this.problem();
		if (problem) throw new ChatWebhookSecretError(problem);
		return this.box.seal(plain, ChatWebhookSecretBox.aad(webhookId));
	}

	/** Opens a sealed secret of a webhook row. @throws ChatWebhookSecretError (`unreadable`). */
	open(sealed: string, webhookId: string): string {
		try {
			return this.box.open(sealed, ChatWebhookSecretBox.aad(webhookId));
		} catch {
			throw new ChatWebhookSecretError('unreadable');
		}
	}

	private static aad(webhookId: string): string {
		return `chat-webhook:signing:${webhookId}`;
	}
}
