// cspell:ignore gzcwh
import {
	constantTimeEqual,
	generateRandomToken,
	hashRandomToken,
	isRandomTokenShaped,
	RANDOM_TOKEN_BYTES,
	randomTokenHashesMatch
} from './hashed-token';

const PREFIX = 'acme_';

describe('hashed random tokens', () => {
	it('makes a new token each time: the prefix, then 256 random bits in base64url', () => {
		const first = generateRandomToken(PREFIX);
		const second = generateRandomToken(PREFIX);

		expect(first.startsWith(PREFIX)).toBe(true);
		expect(Buffer.from(first.slice(PREFIX.length), 'base64url')).toHaveLength(RANDOM_TOKEN_BYTES);
		expect(isRandomTokenShaped(first, PREFIX)).toBe(true);
		expect(first).not.toBe(second);
	});

	it('refuses anything not shaped like a token of that prefix, before any lookup', () => {
		const token = generateRandomToken(PREFIX);
		const notTokens = [
			token.slice(0, -1),
			`${token}x`,
			`${token}\n`,
			token.replace(PREFIX, 'other_'),
			`${PREFIX}${'a'.repeat(42)}!`,
			'../../etc/passwd',
			'',
			undefined,
			null,
			42
		];

		for (const value of notTokens) {
			expect(isRandomTokenShaped(value, PREFIX)).toBe(false);
		}
	});

	it('stores the SHA-256 hex digest, and matches the same token only', () => {
		const token = generateRandomToken(PREFIX);
		const stored = hashRandomToken(token);

		expect(stored).toMatch(/^[0-9a-f]{64}$/);
		expect(stored).not.toContain(token);
		expect(hashRandomToken(token)).toBe(stored);
		expect(randomTokenHashesMatch(stored, hashRandomToken(token))).toBe(true);
		expect(randomTokenHashesMatch(stored, hashRandomToken(generateRandomToken(PREFIX)))).toBe(false);
		expect(randomTokenHashesMatch(stored, 'short')).toBe(false);
	});

	it('matches nothing when no digest is stored', () => {
		expect(randomTokenHashesMatch(null, hashRandomToken(generateRandomToken(PREFIX)))).toBe(false);
		expect(randomTokenHashesMatch(undefined, '')).toBe(false);
		expect(randomTokenHashesMatch('', '')).toBe(false);
	});

	it('compares two strings in constant time, strings of different lengths being different', () => {
		expect(constantTimeEqual('abc', 'abc')).toBe(true);
		expect(constantTimeEqual('abc', 'abd')).toBe(false);
		expect(constantTimeEqual('abc', 'abcd')).toBe(false);
		expect(constantTimeEqual('', '')).toBe(true);
	});

	describe('tokens issued before the helper moved to core', () => {
		it('still verifies a chat webhook URL secret hashed by the former chat helper', () => {
			const token = 'gzcwh_Acme0123456789-_abcdefghijklmnopqrstuvwxyzA';
			const storedByFormerHelper = '2492cb03f183d84e10e1e075ec3631fe398136f407baede0ab8442d253c637df';

			expect(isRandomTokenShaped(token, 'gzcwh_')).toBe(true);
			expect(hashRandomToken(token)).toBe(storedByFormerHelper);
			expect(randomTokenHashesMatch(storedByFormerHelper, hashRandomToken(token))).toBe(true);
		});

		it('still verifies a saved report link token hashed by the former saved-report helper', () => {
			const token = 'gsr_Marie0123456789-_abcdefghijklmnopqrstuvwxyz';
			const storedByFormerHelper = '88f50641d71fb3c1c472ce5e4f510de148fc1c8fce038381f222076673758f2f';

			expect(isRandomTokenShaped(token, 'gsr_')).toBe(true);
			expect(hashRandomToken(token)).toBe(storedByFormerHelper);
			expect(randomTokenHashesMatch(storedByFormerHelper, hashRandomToken(token))).toBe(true);
		});
	});
});
