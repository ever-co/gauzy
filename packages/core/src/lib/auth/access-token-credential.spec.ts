import { CredentialKind } from '@gauzy/contracts';
import { credentialOfAccessToken } from './access-token-credential';
import { buildOAuthAppTokenGrant, OAUTH_APP_TOKEN_CLAIM } from './oauth-app-scope';
import { USER_API_TOKEN_CLAIM } from './user-api-token/user-api-token-session';

describe('credentialOfAccessToken', () => {
	it.each([[undefined], [null], ['text'], [{ id: 'user-1' }]])('is nothing for %p', (payload) => {
		expect(credentialOfAccessToken(payload)).toBeUndefined();
	});

	it('is the API token a session was exchanged for', () => {
		expect(credentialOfAccessToken({ id: 'user-1', [USER_API_TOKEN_CLAIM]: 'token-1' })).toEqual({
			kind: CredentialKind.USER_API_TOKEN,
			id: 'token-1'
		});
	});

	it('is the application a token was issued to, by the public name the token carries', () => {
		const grant = buildOAuthAppTokenGrant('client-1', 'openid profile');

		expect(credentialOfAccessToken({ id: 'user-1', [OAUTH_APP_TOKEN_CLAIM]: grant })).toEqual({
			kind: CredentialKind.OAUTH_CLIENT,
			id: 'client-1'
		});
	});
});
