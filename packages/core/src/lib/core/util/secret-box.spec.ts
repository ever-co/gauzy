// cspell:ignore gzcws
import { ISecretBoxScheme, SecretBox, SecretBoxError, sealedSecretSource } from './secret-box';

const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 8).toString('base64');
const JWT_SECRET = 'acme-installation-specific-jwt-secret';
const SCHEME: ISecretBoxScheme = { prefix: 'ac1', salt: 'acme-salt', info: 'acme-secret-v1' };

/** Runs `work` and returns the {@link SecretBoxError} it throws. */
function errorOf(work: () => unknown): SecretBoxError {
	try {
		work();
	} catch (error) {
		expect(error).toBeInstanceOf(SecretBoxError);
		return error as SecretBoxError;
	}
	throw new Error('Expected a SecretBoxError');
}

/** Runs `work` and returns the code of the {@link SecretBoxError} it throws. */
function codeOf(work: () => unknown): string {
	return errorOf(work).code;
}

describe('SecretBox', () => {
	it('round-trips a secret bound to its context, and never stores it in the clear', () => {
		const box = new SecretBox(SCHEME, { ENCRYPTION_KEY: KEY });
		const sealed = box.seal('acme-signing-secret', 'acme:row-1');

		expect(sealed).toMatch(/^ac1:k:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
		expect(sealed).not.toContain('acme-signing-secret');
		expect(box.seal('acme-signing-secret', 'acme:row-1')).not.toBe(sealed);
		expect(box.open(sealed, 'acme:row-1')).toBe('acme-signing-secret');
		expect(box.sourceOf(sealed)).toBe('k');
	});

	it('fails closed for another context, another key, another scheme or a tampered value', () => {
		const box = new SecretBox(SCHEME, { ENCRYPTION_KEY: KEY });
		const sealed = box.seal('secret', 'acme:row-1');
		const otherKey = new SecretBox(SCHEME, { ENCRYPTION_KEY: OTHER_KEY });
		const otherDerivation = new SecretBox({ ...SCHEME, info: 'acme-secret-v2' }, { ENCRYPTION_KEY: KEY });
		const tampered = sealed.split(':');
		tampered[4] = Buffer.from('tampered').toString('base64url');
		const truncatedTag = sealed.split(':');
		truncatedTag[3] = Buffer.from(truncatedTag[3], 'base64url').subarray(0, 12).toString('base64url');

		expect(codeOf(() => box.open(sealed, 'acme:row-2'))).toBe('unreadable');
		expect(codeOf(() => otherKey.open(sealed, 'acme:row-1'))).toBe('unreadable');
		expect(codeOf(() => otherDerivation.open(sealed, 'acme:row-1'))).toBe('unreadable');
		expect(codeOf(() => box.open(tampered.join(':'), 'acme:row-1'))).toBe('unreadable');
		expect(codeOf(() => box.open(truncatedTag.join(':'), 'acme:row-1'))).toBe('unreadable');
	});

	it('answers malformed for a value that is not one of its own', () => {
		const box = new SecretBox(SCHEME, { ENCRYPTION_KEY: KEY });
		const sealed = box.seal('secret', 'acme:row-1');
		const otherPrefix = sealed.replace(/^ac1:/, 'zz1:');
		const unknownSource = sealed.replace(/^ac1:k:/, 'ac1:x:');

		for (const value of ['plain-text', otherPrefix, unknownSource, `${sealed}:extra`, '', null, undefined]) {
			expect(sealedSecretSource(value, SCHEME.prefix)).toBeNull();
			expect(codeOf(() => box.open(value as string, 'acme:row-1'))).toBe('malformed');
		}
	});

	it('answers material_missing when the key its value names is gone', () => {
		const sealed = new SecretBox(SCHEME, { ENCRYPTION_KEY: KEY }).seal('secret', 'acme:row-1');

		expect(codeOf(() => new SecretBox(SCHEME, {}).open(sealed, 'acme:row-1'))).toBe('material_missing');
		expect(codeOf(() => new SecretBox(SCHEME, { JWT_SECRET }).open(sealed, 'acme:row-1'))).toBe('material_missing');
		expect(codeOf(() => new SecretBox(SCHEME, { ENCRYPTION_KEY: 'secret' }).open(sealed, 'acme:row-1'))).toBe(
			'material_missing'
		);
	});

	it('uses a key derived from JWT_SECRET only when ENCRYPTION_KEY is unset, and reads it back after ENCRYPTION_KEY is set', () => {
		const sealed = new SecretBox(SCHEME, { JWT_SECRET }).seal('secret', 'acme:row-1');
		const both = new SecretBox(SCHEME, { ENCRYPTION_KEY: KEY, JWT_SECRET });

		expect(sealed.startsWith('ac1:j:')).toBe(true);
		expect(both.open(sealed, 'acme:row-1')).toBe('secret');
		expect(both.seal('secret', 'acme:row-1').startsWith('ac1:k:')).toBe(true);
	});

	it('tells why it cannot seal, and refuses to seal with a malformed, published or missing key', () => {
		const cases: Array<[Record<string, string>, string]> = [
			[{ ENCRYPTION_KEY: 'too-short' }, 'encryption_key_malformed'],
			[{ ENCRYPTION_KEY: 'secret', JWT_SECRET }, 'encryption_key_default'],
			[{}, 'no_secret'],
			[{ ENCRYPTION_KEY: '   ' }, 'no_secret'],
			[{ JWT_SECRET: 'secretKey' }, 'jwt_secret_default']
		];

		for (const [env, problem] of cases) {
			const box = new SecretBox(SCHEME, env);
			expect(box.problem()).toBe(problem);
			expect(box.usable()).toBe(false);
			expect(codeOf(() => box.seal('secret', 'acme:row-1'))).toBe(problem);
		}
		expect(new SecretBox(SCHEME, { ENCRYPTION_KEY: KEY }).usable()).toBe(true);
		expect(new SecretBox(SCHEME, { JWT_SECRET }).usable()).toBe(true);
	});

	it('never puts key material, a secret or a ciphertext in its errors', () => {
		const sealed = new SecretBox(SCHEME, { ENCRYPTION_KEY: KEY }).seal('acme-signing-secret', 'acme:row-1');
		const { message } = errorOf(() =>
			new SecretBox(SCHEME, { ENCRYPTION_KEY: OTHER_KEY }).open(sealed, 'acme:row-1')
		);

		expect(message).not.toContain(OTHER_KEY);
		expect(message).not.toContain(sealed.split(':')[4]);
		expect(message).not.toContain('acme-signing-secret');
	});

	describe('secrets sealed before the box moved to core', () => {
		it('opens a chat webhook signing secret sealed by the former chat box, under either key source', () => {
			const chat = new SecretBox(
				{ prefix: 'cw1', salt: 'gauzy-chat-webhook', info: 'gauzy-chat-webhook-signing-v1' },
				{ ENCRYPTION_KEY: KEY, JWT_SECRET }
			);
			// cspell:disable-next-line
			const sealedUnderEncryptionKey =
				'cw1:k:FRatiS8SYSSDRE9N:BYKfFGKTsUSCXgL63W_HIg:krLM7LoiAyhcgISj6uaxfpwl3Zgm1rTsWQ';
			// cspell:disable-next-line
			const sealedUnderJwtSecret =
				'cw1:j:vhG66imE0mONOtZh:NePOc6aBBQvsuV_TbrxA2Q:VgQieo2TTIC-9nSQd9TW-8901r13fklYDw';

			expect(chat.open(sealedUnderEncryptionKey, 'chat-webhook:signing:webhook-1')).toBe(
				'gzcws_acme-signing-secret'
			);
			expect(chat.open(sealedUnderJwtSecret, 'chat-webhook:signing:webhook-1')).toBe('gzcws_acme-signing-secret');
		});

		it('opens an Inbox provider credential sealed by the former Inbox box, under either key source', () => {
			const inbox = new SecretBox(
				{ prefix: 'ib1', salt: 'gauzy-inbox', info: 'gauzy-inbox-secret-v1' },
				{ ENCRYPTION_KEY: KEY, JWT_SECRET }
			);
			// cspell:disable-next-line
			const sealedUnderEncryptionKey =
				'ib1:k:5J8fxZz8tWvaXn6_:XXKkcneqH7NCFcefH3qf0g:o3ttiKOavaWJtOgfIaS1qasa7tqb';
			// cspell:disable-next-line
			const sealedUnderJwtSecret = 'ib1:j:_inkVnjaOfGtMZ12:QBNPWFqX-kkMNWO4Rc_JaQ:LPKUBQhvHWqNLaeIf49r6DNq23-F';

			expect(inbox.open(sealedUnderEncryptionKey, 'inbox:provider_config:row-1')).toBe('{"apiKey":"acme-key"}');
			expect(inbox.open(sealedUnderJwtSecret, 'inbox:provider_config:row-1')).toBe('{"apiKey":"acme-key"}');
		});
	});
});
