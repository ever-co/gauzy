import { OAuth2AuthorizationServer } from './oauth-authorization-server';

/** A sign-in on the login form opens a new session: the one the browser arrived with is never the signed-in one. */
describe('OAuth2AuthorizationServer login form: the session of a sign-in', () => {
	const USER = { userId: 'user-1', email: 'sam@example.com' };
	const OAUTH_PARAMS = {
		response_type: 'code',
		client_id: 'client-1',
		redirect_uri: 'https://app.example.com/callback',
		scope: 'openid',
		state: 'state-1',
		code_challenge: 'challenge',
		code_challenge_method: 'S256'
	};

	interface FakeSession {
		id: string;
		user?: unknown;
		isAuthenticated?: boolean;
		oauthParams?: unknown;
		regenerate: (done: (error?: unknown) => void) => void;
	}

	function build(options: { authenticated?: unknown; oauthParams?: unknown; storeError?: Error } = {}) {
		const req = { body: { email: USER.email, password: 'secret' }, headers: {}, cookies: {} } as {
			body: object;
			headers: object;
			cookies: object;
			session: FakeSession;
		};
		const openSession = (id: string): FakeSession => ({
			id,
			regenerate: (done) => {
				if (options.storeError) {
					done(options.storeError);
					return;
				}
				req.session = openSession('renewed');
				done();
			}
		});
		const arrived = openSession('arrived');
		arrived.oauthParams = options.oauthParams;
		req.session = arrived;

		const authenticated = 'authenticated' in options ? options.authenticated : USER;
		const server = Object.create(OAuth2AuthorizationServer.prototype);
		Object.assign(server, {
			config: {
				loginEndpoint: '/oauth2/login',
				authorizationEndpoint: '/oauth2/authorize',
				baseUrl: 'https://auth.example.com'
			},
			securityLogger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
			authenticateUser: async () => authenticated
		});
		const res = { redirect: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
		return { login: () => server.handleLogin(req, res), req, res, arrived };
	}

	it('signs the person in under a new session id', async () => {
		const { login, req, arrived } = build();

		await login();

		expect(req.session.id).toBe('renewed');
		expect(req.session).toMatchObject({ user: USER, isAuthenticated: true });
		expect(arrived.user).toBeUndefined();
		expect(arrived.isAuthenticated).toBeUndefined();
	});

	it('goes on with the authorization the person came for', async () => {
		const { login, req, res } = build({ oauthParams: OAUTH_PARAMS });

		await login();

		const target = new URL(res.redirect.mock.calls[0][0]);
		expect(`${target.origin}${target.pathname}`).toBe('https://auth.example.com/oauth2/authorize');
		expect(Object.fromEntries(target.searchParams)).toEqual(OAUTH_PARAMS);
		expect(req.session.oauthParams).toBeUndefined();
	});

	it('keeps the session as it was after a wrong password', async () => {
		const { login, req } = build({ authenticated: null, oauthParams: OAUTH_PARAMS });

		await login();

		expect(req.session.id).toBe('arrived');
		expect(req.session.oauthParams).toBe(OAUTH_PARAMS);
	});

	it('signs nobody in when the session cannot be renewed', async () => {
		const { login, res, arrived } = build({ storeError: new Error('store down') });

		await login();

		expect(arrived.isAuthenticated).toBeUndefined();
		expect(res.redirect).toHaveBeenCalledWith('/oauth2/login?error=server_error');
	});
});
