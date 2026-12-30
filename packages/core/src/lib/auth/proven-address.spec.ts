import { awaitingOwnerToken, awaitsOwnerConfirmation, confirmationLinkHashOf, holdsProvenAddress } from './proven-address';

const VERIFIED_AT = new Date('2026-12-01T09:00:00.000Z');

describe('holdsProvenAddress', () => {
	it('says yes for an address its owner confirmed', () => {
		expect(holdsProvenAddress({ emailVerifiedAt: VERIFIED_AT, emailToken: null })).toBe(true);
	});

	it('says no for an address nobody confirmed', () => {
		expect(holdsProvenAddress({ emailVerifiedAt: null, emailToken: 'link-hash' })).toBe(false);
		expect(holdsProvenAddress(null)).toBe(false);
	});

	it('says no while the owner has yet to confirm it, with or without a link sent', () => {
		expect(holdsProvenAddress({ emailVerifiedAt: VERIFIED_AT, emailToken: awaitingOwnerToken() })).toBe(false);
		expect(holdsProvenAddress({ emailVerifiedAt: VERIFIED_AT, emailToken: awaitingOwnerToken('hash') })).toBe(false);
	});

	it('keeps a confirmed account confirmed when an old link was left on it', () => {
		expect(holdsProvenAddress({ emailVerifiedAt: VERIFIED_AT, emailToken: '$scrypt$old-link' })).toBe(true);
	});
});

describe('the confirmation link of an account that awaits its owner', () => {
	it('is read back as it was stored', () => {
		const emailToken = awaitingOwnerToken('$scrypt$link');

		expect(awaitsOwnerConfirmation({ emailToken })).toBe(true);
		expect(confirmationLinkHashOf({ emailToken })).toBe('$scrypt$link');
	});

	it('is empty when no link was sent', () => {
		expect(confirmationLinkHashOf({ emailToken: awaitingOwnerToken() })).toBe('');
		expect(confirmationLinkHashOf({ emailToken: null })).toBe('');
	});

	it('is the stored value for any other account', () => {
		expect(confirmationLinkHashOf({ emailToken: '$scrypt$link' })).toBe('$scrypt$link');
	});
});
