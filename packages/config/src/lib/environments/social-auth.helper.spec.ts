import { resolveSocialAuthStateCheck } from './social-auth.helper';

describe('resolveSocialAuthStateCheck', () => {
	it.each([undefined, '', ' ', 'false', '0', 'yes', 'XXXXXXX'])('stays off for %p', (value) => {
		expect(resolveSocialAuthStateCheck({ SOCIAL_AUTH_STATE_CHECK: value })).toBe(false);
	});

	it.each(['true', ' TRUE '])('is on for %p', (value) => {
		expect(resolveSocialAuthStateCheck({ SOCIAL_AUTH_STATE_CHECK: value })).toBe(true);
	});
});
