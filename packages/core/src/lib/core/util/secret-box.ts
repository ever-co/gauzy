import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { isKnownDefaultSecret } from '@gauzy/contracts';

type Env = Record<string, string | undefined>;

/**
 * Where the key of a sealed value comes from: `k` = `ENCRYPTION_KEY`, `j` = a key derived from `JWT_SECRET` (only when
 * `ENCRYPTION_KEY` is unset and `JWT_SECRET` is not a published default).
 */
export type SecretKeySource = 'k' | 'j';

/** Why secrets cannot be sealed with the keys of this process. */
export type SecretKeyProblem =
	'encryption_key_malformed' | 'encryption_key_default' | 'no_secret' | 'jwt_secret_default';

/**
 * Why a sealed value cannot be opened: it is not a value of this box (`malformed`), the key it names is gone
 * (`material_missing`), or it fails its check (`unreadable`: another row, another key, or tampered).
 */
export type SecretOpenProblem = 'malformed' | 'material_missing' | 'unreadable';

/**
 * What keeps the values of one box apart from every other box's: its own stored prefix and its own key derivation, so
 * a value of one can never be read as the other.
 */
export interface ISecretBoxScheme {
	/** The first field of the stored form, for example `cw1`. */
	readonly prefix: string;
	/** The HKDF salt the key is derived with. */
	readonly salt: string;
	/** The HKDF info the key is derived with. */
	readonly info: string;
}

/** A secret that cannot be sealed or opened. Never carries key material, a secret or a ciphertext. */
export class SecretBoxError extends Error {
	constructor(readonly code: SecretKeyProblem | SecretOpenProblem) {
		super(SecretBoxError.describe(code));
		this.name = 'SecretBoxError';
	}

	private static describe(code: SecretBoxError['code']): string {
		switch (code) {
			case 'encryption_key_malformed':
				return 'ENCRYPTION_KEY is set but is not a base64-encoded 32-byte key; secrets cannot be stored. Generate one with `openssl rand -base64 32`.';
			case 'encryption_key_default':
				return 'ENCRYPTION_KEY is a value published in the Gauzy repository; secrets cannot be stored safely.';
			case 'no_secret':
				return 'Set ENCRYPTION_KEY (a base64-encoded 32-byte key) on the API: secrets are stored encrypted.';
			case 'jwt_secret_default':
				return 'ENCRYPTION_KEY is unset and JWT_SECRET is a value published in the Gauzy repository; set ENCRYPTION_KEY.';
			default:
				return `A stored secret cannot be read (${code}).`;
		}
	}
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const SEALED_PARTS = 5;

/** Whether an environment value holds more than blanks. */
function isSet(value: string | undefined): value is string {
	return typeof value === 'string' && value.trim() !== '';
}

/** Whether an environment value is set and is not one of the values published in the repository. */
function isPrivateSecret(value: string | undefined): value is string {
	if (!isSet(value)) {
		return false;
	}
	return !isKnownDefaultSecret(value);
}

/** The 32 bytes of an `ENCRYPTION_KEY`, or null when it is unset, published or not a base64 32-byte key. */
function encryptionKeyBytes(raw: string | undefined): Buffer | null {
	if (!isPrivateSecret(raw)) {
		return null;
	}
	const key = Buffer.from(raw.trim(), 'base64');
	if (key.length !== KEY_BYTES) {
		return null;
	}
	return key;
}

/** The bytes of a `JWT_SECRET` as written, or null when it is unset or published. */
function jwtSecretBytes(raw: string | undefined): Buffer | null {
	if (!isPrivateSecret(raw)) {
		return null;
	}
	return Buffer.from(raw, 'utf8');
}

/** The key source a stored field names, or null. */
function keySourceOf(field: string): SecretKeySource | null {
	if (field === 'k' || field === 'j') {
		return field;
	}
	return null;
}

/**
 * The key source a stored value was sealed with, or null when it is not a value of the box with this prefix.
 *
 * @param sealed The stored value.
 * @param prefix The prefix of the box's scheme.
 */
export function sealedSecretSource(sealed: unknown, prefix: string): SecretKeySource | null {
	if (typeof sealed !== 'string') {
		return null;
	}
	const parts = sealed.split(':');
	if (parts.length !== SEALED_PARTS) {
		return null;
	}
	if (parts[0] !== prefix) {
		return null;
	}
	return keySourceOf(parts[1]);
}

/**
 * Seals secrets the platform must read back (AES-256-GCM): a signing secret it signs with, a provider credential it
 * sends. They are encrypted rather than hashed, and a copy of the database alone cannot open them.
 *
 * - The key is derived (HKDF-SHA256, with the scheme's salt and info) from `ENCRYPTION_KEY` (a base64 32-byte key); a
 *   malformed or published value is refused rather than replaced. Only when it is unset, from a `JWT_SECRET` that is
 *   not a published default; with neither, nothing is sealed. Never a random per-process key: a stored secret must
 *   survive a restart.
 * - The ciphertext is bound to its context (`aad`, for example the purpose and the row), so a stored value cannot be
 *   moved to another column or another tenant's row and still open.
 * - The stored form names its key source (`<prefix>:<k|j>:<iv>:<tag>:<ciphertext>`, base64url), so a secret sealed
 *   under `JWT_SECRET` still opens after `ENCRYPTION_KEY` is set.
 */
export class SecretBox {
	constructor(
		private readonly scheme: ISecretBoxScheme,
		private readonly env: Env = process.env
	) {}

	/** Why secrets cannot be sealed with the keys of this process, or null. */
	problem(): SecretKeyProblem | null {
		const encryptionKey = this.env['ENCRYPTION_KEY'];
		if (isSet(encryptionKey)) {
			return SecretBox.encryptionKeyProblem(encryptionKey);
		}
		const jwtSecret = this.env['JWT_SECRET'];
		if (!isSet(jwtSecret)) {
			return 'no_secret';
		}
		if (isKnownDefaultSecret(jwtSecret)) {
			return 'jwt_secret_default';
		}
		return null;
	}

	/** Whether secrets can be sealed now. */
	usable(): boolean {
		return this.problem() === null;
	}

	/**
	 * Seals a secret for one context.
	 *
	 * @throws SecretBoxError with the {@link problem} when no key is usable.
	 */
	seal(plain: string, aad: string): string {
		const problem = this.problem();
		if (problem) {
			throw new SecretBoxError(problem);
		}
		const source = this.preferredSource();
		const key = this.material(source);
		if (!key) {
			throw new SecretBoxError('material_missing');
		}
		const iv = randomBytes(IV_BYTES);
		const cipher = createCipheriv('aes-256-gcm', key, iv);
		cipher.setAAD(Buffer.from(aad, 'utf8'));
		const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
		const tag = cipher.getAuthTag();
		return [
			this.scheme.prefix,
			source,
			iv.toString('base64url'),
			tag.toString('base64url'),
			ciphertext.toString('base64url')
		].join(':');
	}

	/** The key source a stored value was sealed with, or null when it is not a value of this box. */
	sourceOf(sealed: unknown): SecretKeySource | null {
		return sealedSecretSource(sealed, this.scheme.prefix);
	}

	/**
	 * Opens a stored value of one context. Fails closed.
	 *
	 * @throws SecretBoxError (`malformed`, `material_missing` or `unreadable`) when it cannot.
	 */
	open(sealed: string, aad: string): string {
		const source = this.sourceOf(sealed);
		if (!source) {
			throw new SecretBoxError('malformed');
		}
		const key = this.material(source);
		if (!key) {
			throw new SecretBoxError('material_missing');
		}
		const [, , ivText, tagText, ciphertextText] = sealed.split(':');
		try {
			// A full 16-byte tag only: a truncated tag would make a forgery cheaper.
			const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivText, 'base64url'), {
				authTagLength: AUTH_TAG_BYTES
			});
			decipher.setAAD(Buffer.from(aad, 'utf8'));
			decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
			const plain = Buffer.concat([decipher.update(Buffer.from(ciphertextText, 'base64url')), decipher.final()]);
			return plain.toString('utf8');
		} catch {
			throw new SecretBoxError('unreadable');
		}
	}

	private preferredSource(): SecretKeySource {
		if (isSet(this.env['ENCRYPTION_KEY'])) {
			return 'k';
		}
		return 'j';
	}

	private material(source: SecretKeySource): Buffer | null {
		const input = this.keyInput(source);
		if (!input) {
			return null;
		}
		const salt = Buffer.from(this.scheme.salt, 'utf8');
		const info = Buffer.from(this.scheme.info, 'utf8');
		return Buffer.from(hkdfSync('sha256', input, salt, info, KEY_BYTES));
	}

	private keyInput(source: SecretKeySource): Buffer | null {
		if (source === 'k') {
			return encryptionKeyBytes(this.env['ENCRYPTION_KEY']);
		}
		return jwtSecretBytes(this.env['JWT_SECRET']);
	}

	private static encryptionKeyProblem(encryptionKey: string): SecretKeyProblem | null {
		if (isKnownDefaultSecret(encryptionKey)) {
			return 'encryption_key_default';
		}
		const key = Buffer.from(encryptionKey.trim(), 'base64');
		if (key.length !== KEY_BYTES) {
			return 'encryption_key_malformed';
		}
		return null;
	}
}
