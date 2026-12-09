import {
	DEFAULT_PUBLIC_FORM_CHALLENGE,
	DEFAULT_PUBLIC_FORM_PER_ADDRESS,
	DEFAULT_PUBLIC_FORM_PER_FORM,
	DEFAULT_PUBLIC_FORM_RENDER_TOKEN,
	DEFAULT_PUBLIC_FORM_TRAP_FIELD,
	PUBLIC_FORM_MAX_DIFFICULTY_BITS,
	resolvePublicFormDefencePolicy
} from './public-form-defence.policy';
import { hasBlockedDomain, isBlockedAddress, isTrapFilled } from './public-form-defence.rules';

describe('resolvePublicFormDefencePolicy', () => {
	it('applies the defaults of the specification when the caller states nothing', () => {
		const rules = resolvePublicFormDefencePolicy();

		expect(rules.trapField).toBe(DEFAULT_PUBLIC_FORM_TRAP_FIELD);
		expect(rules.renderToken).toEqual({ minimumFillMs: 3_000, maxAgeMs: 86_400_000 });
		expect(rules.perAddress).toEqual({ limit: 10, windowMs: 60_000 });
		expect(rules.perForm).toEqual({ limit: 1_000, windowMs: 3_600_000 });
		expect(rules.perIdentity).toEqual({});
		expect(rules.challenge).toEqual(DEFAULT_PUBLIC_FORM_CHALLENGE);
		expect(rules.blockedDomains).toEqual([]);
		expect(rules.blockedAddresses).toEqual([]);
	});

	it('turns a rule off with false', () => {
		const rules = resolvePublicFormDefencePolicy({
			trapField: false,
			renderToken: false,
			perAddress: false,
			perForm: false,
			challenge: false
		});

		expect(rules.trapField).toBeNull();
		expect(rules.renderToken).toBeNull();
		expect(rules.perAddress).toBeNull();
		expect(rules.perForm).toBeNull();
		expect(rules.challenge).toBeNull();
	});

	it("keeps the caller's own values over the defaults, field by field", () => {
		const rules = resolvePublicFormDefencePolicy({
			trapField: 'homepage',
			renderToken: { minimumFillMs: 5_000 },
			perAddress: { limit: 10, windowMs: 3_600_000 },
			challenge: { afterAddressHits: 1 }
		});

		expect(rules.trapField).toBe('homepage');
		expect(rules.renderToken).toEqual({ ...DEFAULT_PUBLIC_FORM_RENDER_TOKEN, minimumFillMs: 5_000 });
		expect(rules.perAddress).toEqual({ limit: 10, windowMs: 3_600_000 });
		expect(rules.challenge).toEqual({ ...DEFAULT_PUBLIC_FORM_CHALLENGE, afterAddressHits: 1 });
	});

	it('falls back to the default for a limit the counters cannot enforce', () => {
		const rules = resolvePublicFormDefencePolicy({
			perAddress: { limit: 2.5, windowMs: 60_000 },
			perForm: { limit: 10, windowMs: 0 },
			perIdentity: { email: { limit: -1, windowMs: 60_000 }, phone: { limit: 2, windowMs: 60_000 } }
		});

		expect(rules.perAddress).toEqual(DEFAULT_PUBLIC_FORM_PER_ADDRESS);
		expect(rules.perForm).toEqual(DEFAULT_PUBLIC_FORM_PER_FORM);
		expect(rules.perIdentity).toEqual({ phone: { limit: 2, windowMs: 60_000 } });
	});

	it('keeps the default of a field left undefined or null, or given as a negative or endless number', () => {
		const rules = resolvePublicFormDefencePolicy({
			renderToken: { minimumFillMs: undefined, maxAgeMs: null },
			perAddress: { limit: 5, windowMs: undefined },
			challenge: { afterAddressHits: -1, difficultyBits: 8, lifetimeMs: Number.POSITIVE_INFINITY }
		});

		expect(rules.renderToken).toEqual(DEFAULT_PUBLIC_FORM_RENDER_TOKEN);
		expect(rules.perAddress).toEqual({ limit: 5, windowMs: DEFAULT_PUBLIC_FORM_PER_ADDRESS.windowMs });
		expect(rules.challenge).toEqual({ ...DEFAULT_PUBLIC_FORM_CHALLENGE, difficultyBits: 8 });
	});

	it('keeps the challenge answerable by a browser', () => {
		const hard = resolvePublicFormDefencePolicy({ challenge: { difficultyBits: 64 } });
		const none = resolvePublicFormDefencePolicy({ challenge: { difficultyBits: 0 } });

		expect(hard.challenge?.difficultyBits).toBe(PUBLIC_FORM_MAX_DIFFICULTY_BITS);
		expect(none.challenge?.difficultyBits).toBe(1);
	});

	it('uses the default trap field for a blank name', () => {
		expect(resolvePublicFormDefencePolicy({ trapField: '  ' }).trapField).toBe(DEFAULT_PUBLIC_FORM_TRAP_FIELD);
	});
});

describe('isTrapFilled', () => {
	it('lets an empty trap field through', () => {
		expect(isTrapFilled(undefined)).toBe(false);
		expect(isTrapFilled(null)).toBe(false);
		expect(isTrapFilled('')).toBe(false);
		expect(isTrapFilled('   ')).toBe(false);
	});

	it('catches any value in the trap field', () => {
		expect(isTrapFilled('https://example.com')).toBe(true);
		expect(isTrapFilled(0)).toBe(true);
		expect(isTrapFilled(['x'])).toBe(true);
	});
});

describe('isBlockedAddress', () => {
	it('blocks an exact IPv4 address and an IPv4 range', () => {
		expect(isBlockedAddress('203.0.113.7', ['203.0.113.7'])).toBe(true);
		expect(isBlockedAddress('198.51.100.20', ['198.51.100.0/24'])).toBe(true);
		expect(isBlockedAddress('198.51.101.20', ['198.51.100.0/24'])).toBe(false);
	});

	it('blocks the whole /64 of a listed IPv6 address, the unit visitors are counted by', () => {
		expect(isBlockedAddress('2001:db8:0:0::/64', ['2001:db8::42'])).toBe(true);
		expect(isBlockedAddress('2001:db8:0:0::/64', ['2001:db8::/48'])).toBe(true);
		expect(isBlockedAddress('2001:db8:1:0::/64', ['2001:db8::42'])).toBe(false);
	});

	it('blocks only the IPv4 address or range an IPv4-mapped entry names', () => {
		expect(isBlockedAddress('203.0.113.7', ['::ffff:203.0.113.7'])).toBe(true);
		expect(isBlockedAddress('198.51.100.20', ['::ffff:203.0.113.7'])).toBe(false);
		expect(isBlockedAddress('203.0.113.7', ['::ffff:cb00:7107'])).toBe(true);
		expect(isBlockedAddress('203.0.113.200', ['::ffff:203.0.113.0/120'])).toBe(true);
		expect(isBlockedAddress('203.0.114.1', ['::ffff:203.0.113.0/120'])).toBe(false);
	});

	it('skips an IPv4-mapped range shorter than /96, which would reach beyond the IPv4 addresses', () => {
		expect(isBlockedAddress('198.51.100.20', ['::ffff:203.0.113.0/64'])).toBe(false);
		expect(isBlockedAddress('203.0.113.7', ['::ffff:203.0.113.0/95'])).toBe(false);
	});

	it('never blocks an IPv4 visitor with an IPv6 entry', () => {
		expect(isBlockedAddress('198.51.100.20', ['::1', '::/0', '2001:db8::/32'])).toBe(false);
	});

	it('checks an IPv4-mapped visitor address as its IPv4 form', () => {
		expect(isBlockedAddress('::ffff:203.0.113.7', ['203.0.113.7'])).toBe(true);
		expect(isBlockedAddress('::ffff:198.51.100.20', ['203.0.113.7'])).toBe(false);
	});

	it('skips entries that are no address or range, and never blocks an unresolved visitor', () => {
		expect(isBlockedAddress('203.0.113.7', ['not-an-address', '203.0.113.0/40', '203.0.113.0/x'])).toBe(false);
		expect(isBlockedAddress('unresolved-client', ['203.0.113.7'])).toBe(false);
	});
});

describe('hasBlockedDomain', () => {
	it('blocks a listed domain and its sub-domains, without case', () => {
		expect(hasBlockedDomain(['marie@Spam.Example'], ['spam.example'])).toBe(true);
		expect(hasBlockedDomain(['marie@mail.spam.example'], ['@spam.example'])).toBe(true);
	});

	it('lets other domains through, even one that merely ends with the same letters', () => {
		expect(hasBlockedDomain(['marie@notspam.example'], ['spam.example'])).toBe(false);
		expect(hasBlockedDomain(['marie@example.com', 'no-domain'], ['spam.example'])).toBe(false);
		expect(hasBlockedDomain(['marie@spam.example'], [])).toBe(false);
	});
});
