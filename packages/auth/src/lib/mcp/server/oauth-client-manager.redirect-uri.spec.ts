/** This project's Jest setup compiles without `esModuleInterop`: the default import of `bcryptjs` would be undefined. */
jest.mock('bcryptjs', () => ({
	__esModule: true,
	default: { hash: async () => 'a-stand-in-hash' }
}));

import { OAuth2ClientManager } from './oauth-client-manager';

/**
 * An authorization code goes to an address the client registered, and to no other. An app installed on a computer or a
 * phone registers an address of its own scheme (`planner://auth/callback`).
 */
describe('OAuth2ClientManager.isValidRedirectUri', () => {
	async function clientOf(redirectUri: string) {
		const manager = new OAuth2ClientManager();
		const { client_id } = await manager.registerClient({ client_name: 'Planner', redirect_uris: [redirectUri] } as any);
		return (target: string) => manager.isValidRedirectUri(client_id, target);
	}

	it('keeps an app scheme to the app that registered it', async () => {
		const accepts = await clientOf('planner://auth/callback');

		expect(accepts('planner://auth/callback')).toBe(true);
		expect(accepts('planner://auth/callback?from=desktop')).toBe(true);
		expect(accepts('otherapp://auth/callback')).toBe(false);
		expect(accepts('planner://elsewhere/callback')).toBe(false);
	});

	it('matches a web address as before', async () => {
		const accepts = await clientOf('https://planner.example.com/callback');

		expect(accepts('https://planner.example.com:443/callback?from=web')).toBe(true);
		expect(accepts('http://planner.example.com/callback')).toBe(false);
		expect(accepts('https://planner.example.com:8443/callback')).toBe(false);
		expect(accepts('https://elsewhere.example.com/callback')).toBe(false);
		expect(accepts('https://planner.example.com/other')).toBe(false);
	});
});
