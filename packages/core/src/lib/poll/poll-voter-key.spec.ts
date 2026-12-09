import { createHash } from 'node:crypto';
import { anonymousVoterHashes } from './poll-voter-key';

const TENANT = 'tenant-acme';
const POLL = 'poll-offsite';
const MARIE = 'user-marie';
const OWN_KEY = 'acme-poll-test-encryption-key';
const OTHER_KEY = 'acme-poll-test-signing-secret';

const UNKEYED = createHash('sha256').update(`${TENANT}:${POLL}:${MARIE}`, 'utf8').digest('hex');

describe('anonymousVoterHashes', () => {
	beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	it('hashes a voter without a key when no secret of its own is set', () => {
		expect(anonymousVoterHashes(TENANT, POLL, MARIE, {})).toEqual([UNKEYED]);
	});

	it('stores a new ballot under the configured key, and still finds one cast before any key was set', () => {
		const hashes = anonymousVoterHashes(TENANT, POLL, MARIE, { ENCRYPTION_KEY: OWN_KEY });

		expect(hashes).toHaveLength(2);
		expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
		expect(hashes[0]).not.toBe(UNKEYED);
		expect(hashes[1]).toBe(UNKEYED);
	});

	it('finds a ballot hashed under JWT_SECRET once ENCRYPTION_KEY is set', () => {
		const [underJwtSecret] = anonymousVoterHashes(TENANT, POLL, MARIE, { JWT_SECRET: OTHER_KEY });
		const both = anonymousVoterHashes(TENANT, POLL, MARIE, { ENCRYPTION_KEY: OWN_KEY, JWT_SECRET: OTHER_KEY });

		expect(both).toHaveLength(3);
		expect(both[0]).not.toBe(underJwtSecret);
		expect(both).toContain(underJwtSecret);
	});

	it('gives each poll and each voter hashes of their own', () => {
		const env = { ENCRYPTION_KEY: OWN_KEY };
		const [marie] = anonymousVoterHashes(TENANT, POLL, MARIE, env);

		expect(anonymousVoterHashes(TENANT, 'poll-lunch', MARIE, env)[0]).not.toBe(marie);
		expect(anonymousVoterHashes(TENANT, POLL, 'user-paul', env)[0]).not.toBe(marie);
	});
});
