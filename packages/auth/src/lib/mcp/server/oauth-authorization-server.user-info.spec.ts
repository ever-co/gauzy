import { OAuth2AuthorizationServer } from './oauth-authorization-server';

/** The user info endpoint answers the holder of an access token, not the holder of a refresh token. */
describe('mcp-auth user info: which token opens it', () => {
	const RESPONSE = {};
	const USER = { userId: 'user-1', name: 'Sam', email: 'sam@example.com' };

	function build(tokenType: string) {
		const userInfoProvider = jest.fn(async () => USER);
		const errorHandler = { handleAuthError: jest.fn(), handleStandardError: jest.fn() };
		const responseBuilder = { sendUserInfoResponse: jest.fn() };
		const server = Object.create(OAuth2AuthorizationServer.prototype);
		Object.assign(server, {
			config: { baseUrl: 'https://auth.example.com' },
			errorHandler,
			responseBuilder,
			userInfoProvider,
			tokenManager: { isTokenRevoked: () => false },
			oAuthValidator: {
				extractBearerToken: () => 'signed',
				validateToken: async () => ({
					valid: true,
					subject: USER.userId,
					scopes: ['openid', 'email'],
					payload: { sub: USER.userId, token_type: tokenType }
				})
			},
			securityLogger: { log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
		});
		return { server, errorHandler, responseBuilder, userInfoProvider };
	}

	it('refuses a refresh token', async () => {
		const { server, errorHandler, responseBuilder, userInfoProvider } = build('refresh_token');

		await server.handleUserInfo({ headers: {} }, RESPONSE);

		expect(userInfoProvider).not.toHaveBeenCalled();
		expect(responseBuilder.sendUserInfoResponse).not.toHaveBeenCalled();
		expect(errorHandler.handleAuthError).toHaveBeenCalledWith(
			RESPONSE,
			expect.objectContaining({ error: 'invalid_token' }),
			'https://auth.example.com/.well-known/oauth-protected-resource'
		);
	});

	it('answers an access token', async () => {
		const { server, errorHandler, responseBuilder } = build('access_token');

		await server.handleUserInfo({ headers: {} }, RESPONSE);

		expect(errorHandler.handleAuthError).not.toHaveBeenCalled();
		expect(responseBuilder.sendUserInfoResponse).toHaveBeenCalledWith(
			RESPONSE,
			expect.objectContaining({ sub: USER.userId, email: USER.email })
		);
	});
});
