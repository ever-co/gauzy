import type { AxiosError } from 'axios';
import type { GauzyApiClient } from './api-client';
import type { runWithAuthKey as RunWithAuthKey } from './auth-context';
import type { AuthManager } from './auth-manager';

/**
 * The server signs in as it starts (GAUZY_AUTO_LOGIN) and does not wait for the answer. A tool called meanwhile had
 * no token yet: its request left unsigned, the API answered 401 and the tool reported a bare "Request failed with
 * status code 401", though the same call a few seconds later worked. A request now waits for the sign-in, or the
 * token refresh, in flight, for as long as a request may take, and leaves with the token it gives.
 */

const API_TOKEN = `gzp_${'A1b2-C3d4_'.repeat(4)}xyz`;
const OPERATOR = { email: 'operator@example.com', password: 'operator-password' };
const LINA = { email: 'lina@example.com', password: 'lina-password' };

const mockEnvironment = {
	baseUrl: 'http://api.test',
	apiTimeout: 1000,
	debug: false,
	auth: { autoLogin: true, email: OPERATOR.email, password: OPERATOR.password, apiToken: '' }
};
jest.mock('../environments/environment', () => ({ environment: mockEnvironment }));

// The reason a refused API token is written to the log with is not what these tests read
jest.mock('@nestjs/common', () => {
	class SilentLogger {
		log = () => undefined;
		warn = () => undefined;
		error = () => undefined;
		debug = () => undefined;
	}
	return { ...jest.requireActual('@nestjs/common'), Logger: SilentLogger };
});

interface IFakeRequest {
	method: string;
	url: string;
	authorization?: string;
	tenantId?: string;
	body?: Record<string, unknown>;
}

interface IFakeReply {
	status: number;
	data?: unknown;
	/** The request fails before any answer, with this message, as a dropped connection does */
	networkError?: string;
}

type FakeRoute = (request: IFakeRequest) => IFakeReply | Promise<IFakeReply>;

/** The API the client talks to in a test: each test answers its requests, when it chooses to */
let mockServer: FakeRoute;
const mockRequests: IFakeRequest[] = [];

/** Takes the place of axios' HTTP adapter: nothing leaves the process */
async function mockAdapter(config: any) {
	const { AxiosError } = jest.requireActual('axios');
	const request: IFakeRequest = {
		method: String(config.method).toUpperCase(),
		url: config.url,
		authorization: config.headers?.Authorization,
		tenantId: config.headers?.get?.('Tenant-Id') ?? undefined,
		body: config.data ? JSON.parse(config.data) : undefined
	};
	mockRequests.push(request);
	const reply = await mockServer(request);
	if (reply.networkError) {
		throw new AxiosError(reply.networkError, 'ECONNRESET', config, {});
	}
	const response = { data: reply.data, status: reply.status, statusText: '', headers: {}, config, request: {} };
	if (reply.status >= 400) {
		throw new AxiosError(
			`Request failed with status code ${reply.status}`,
			'ERR_BAD_REQUEST',
			config,
			{},
			response
		);
	}
	return response;
}

jest.mock('axios', () => {
	const actual = jest.requireActual('axios');
	const create = (config: Record<string, unknown>) => actual.default.create({ ...config, adapter: mockAdapter });
	return { ...actual, __esModule: true, default: { ...actual.default, create } };
});

/** An access token the client reads an expiry from, `seconds` ahead */
const accessToken = (name: string, seconds = 3600) =>
	[
		Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
		Buffer.from(JSON.stringify({ sub: name, exp: Math.floor(Date.now() / 1000) + seconds })).toString('base64url'),
		'signature'
	].join('.');

const TIMER_STATUS = '/api/timesheet/timer/status';
const TENANT = 'tenant-1';
const USER = { id: 'user-1', tenantId: TENANT, employee: { organizationId: 'organization-1' } };
const UNAUTHORIZED: IFakeReply = { status: 401, data: { statusCode: 401, message: 'Unauthorized' } };
const RUNNING = { running: false };

/** What `POST /api/auth/login` answers to credentials it accepts */
const signedIn = (token: string): IFakeReply => ({
	status: 200,
	data: { token, refresh_token: 'refresh-1', user: { id: USER.id } }
});

const callsTo = (url: string) => mockRequests.filter((request) => request.url === url);
const tokensSentTo = (url: string) => callsTo(url).map((request) => request.authorization);

/**
 * The API: a test answers the routes of a sign-in; every other route answers as the API does, 401 to a request that
 * carries no token
 */
function serve(routes: { login?: FakeRoute; exchange?: FakeRoute; refresh?: FakeRoute; other?: FakeRoute }) {
	mockServer = (request) => {
		if (request.url === '/api/auth/login' && routes.login) {
			return routes.login(request);
		}
		if (request.url === '/api/auth/api-token/exchange' && routes.exchange) {
			return routes.exchange(request);
		}
		if (request.url === '/api/auth/refresh-token' && routes.refresh) {
			return routes.refresh(request);
		}
		if (request.url === '/api/user/me') {
			return { status: 200, data: USER };
		}
		if (routes.other) {
			return routes.other(request);
		}
		return request.authorization ? { status: 200, data: RUNNING } : UNAUTHORIZED;
	};
}

/** An answer the API gives only when the test lets it */
function heldAnswer() {
	let give!: (reply: IFakeReply) => void;
	const reply = new Promise<IFakeReply>((resolve) => (give = resolve));
	return { reply, give };
}

/** Lets everything that can run now run: a request that waits for nothing has left by then */
async function turns(): Promise<void> {
	for (let turn = 0; turn < 20; turn++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

interface IStartedServer {
	apiClient: GauzyApiClient;
	authManager: AuthManager;
	runWithAuthKey: typeof RunWithAuthKey;
}

/** Starts the client as the server does: it signs in at once, and this does not wait for the answer */
function startServer(): IStartedServer {
	let started: IStartedServer;
	jest.isolateModules(() => {
		started = {
			apiClient: require('./api-client').apiClient,
			authManager: require('./auth-manager').authManager,
			runWithAuthKey: require('./auth-context').runWithAuthKey
		};
	});
	return started;
}

/** Starts the client and waits for the sign-in it starts with to end */
async function startServerSignedIn(): Promise<IStartedServer> {
	const started = startServer();
	while (started.authManager.getAuthStatus().isLoginInProgress) {
		await new Promise((resolve) => setImmediate(resolve));
	}
	return started;
}

/** A request's answer or its failure, so that a test reads either */
const outcomeOf = (request: Promise<unknown>) => request.catch((error: AxiosError) => error);

describe('GauzyApiClient: a request issued while a sign-in or a token refresh is in flight', () => {
	beforeEach(() => {
		mockEnvironment.apiTimeout = 1000;
		mockEnvironment.auth = { autoLogin: true, email: OPERATOR.email, password: OPERATOR.password, apiToken: '' };
		mockRequests.length = 0;
	});

	describe('the sign-in the server starts with', () => {
		it('holds the requests issued meanwhile, and sends them with the token and the tenant of the sign-in', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { apiClient } = startServer();

			const answers = Promise.all([apiClient.get(TIMER_STATUS), apiClient.get(TIMER_STATUS)].map(outcomeOf));
			await turns();
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);

			const token = accessToken('operator');
			signIn.give(signedIn(token));

			expect(await answers).toEqual([RUNNING, RUNNING]);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
			expect(callsTo(TIMER_STATUS).map((request) => request.tenantId)).toEqual([TENANT, TENANT]);
		});

		it('does the same for a sign-in with GAUZY_API_TOKEN', async () => {
			mockEnvironment.auth = { autoLogin: true, email: '', password: '', apiToken: API_TOKEN };
			const exchange = heldAnswer();
			serve({ exchange: () => exchange.reply });
			const { apiClient } = startServer();

			const answer = outcomeOf(apiClient.get(TIMER_STATUS));
			await turns();
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);

			const token = accessToken('exchanged');
			exchange.give({ status: 200, data: { token } });

			expect(await answer).toEqual(RUNNING);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([`Bearer ${token}`]);
		});

		it('CONTROL: a request issued once signed in leaves at once', async () => {
			const token = accessToken('operator');
			serve({ login: () => signedIn(token) });
			const { apiClient } = await startServerSignedIn();

			await expect(apiClient.get(TIMER_STATUS)).resolves.toEqual(RUNNING);

			expect(tokensSentTo(TIMER_STATUS)).toEqual([`Bearer ${token}`]);
		});
	});

	describe('a sign-in that fails', () => {
		it('fails the requests issued meanwhile with why the email and password gave no session', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { apiClient } = startServer();

			const pending = outcomeOf(apiClient.get<never>(TIMER_STATUS));
			await turns();
			signIn.give({ status: 401, data: { statusCode: 401, message: 'Wrong email or password' } });
			const failure = (await pending) as AxiosError;

			expect(failure.response?.status).toBe(401);
			expect(failure.message).toContain('GAUZY_AUTH_EMAIL and GAUZY_AUTH_PASSWORD');
			expect(failure.message).toContain('Request failed with status code 401: Wrong email or password');
			expect(failure.message).not.toContain(OPERATOR.password);
			// Sent once the sign-in ended, without a token: a route that asks for none still answers
			expect(tokensSentTo(TIMER_STATUS)).toEqual([undefined]);
		});

		it('takes the password out of a reason that quotes it', async () => {
			// An API that repeats the password it refuses
			serve({
				login: () => ({
					status: 401,
					data: { statusCode: 401, message: `No account for ${OPERATOR.email} with ${OPERATOR.password}` }
				})
			});
			const { apiClient, authManager } = await startServerSignedIn();

			const failure = (await outcomeOf(apiClient.get<never>(TIMER_STATUS))) as AxiosError;

			expect(failure.message).toContain(`No account for ${OPERATOR.email} with [REDACTED]`);
			expect(failure.message).not.toContain(OPERATOR.password);
			expect(authManager.getSignInError()).not.toContain(OPERATOR.password);
		});

		it('gives the same reason to a request issued after it failed', async () => {
			serve({ login: () => ({ status: 0, networkError: 'socket hang up' }) });
			const { apiClient } = await startServerSignedIn();

			const failure = (await outcomeOf(apiClient.get<never>(TIMER_STATUS))) as AxiosError;

			expect(failure.response?.status).toBe(401);
			expect(failure.message).toContain('GAUZY_AUTH_EMAIL and GAUZY_AUTH_PASSWORD');
			expect(failure.message).toContain('socket hang up');
		});

		it('fails them with why GAUZY_API_TOKEN gave no session', async () => {
			mockEnvironment.auth = { autoLogin: true, email: '', password: '', apiToken: API_TOKEN };
			const exchange = heldAnswer();
			serve({ exchange: () => exchange.reply });
			const { apiClient } = startServer();

			const pending = outcomeOf(apiClient.get<never>(TIMER_STATUS));
			await turns();
			exchange.give(UNAUTHORIZED);
			const failure = (await pending) as AxiosError;

			expect(failure.response?.status).toBe(401);
			expect(failure.message).toContain('Create a new token in Settings > API Tokens');
			expect(failure.message).not.toContain(API_TOKEN);
		});

		it('keeps no reason once a sign-in gives a session', async () => {
			const token = accessToken('operator');
			let signIns = 0;
			serve({ login: () => (signIns++ === 0 ? UNAUTHORIZED : signedIn(token)) });
			const { apiClient, authManager } = await startServerSignedIn();
			expect(authManager.getSignInError()).toContain('GAUZY_AUTH_EMAIL and GAUZY_AUTH_PASSWORD');

			expect(await apiClient.login()).toEqual({ success: true });

			expect(authManager.getSignInError()).toBeNull();
			await expect(apiClient.get(TIMER_STATUS)).resolves.toEqual(RUNNING);
		});
	});

	describe('the connection test (test_api_connection) once the sign-in failed', () => {
		/** The API: its health route answers whoever asks; a test answers the sign-in */
		const serveWithHealth = (login: FakeRoute) =>
			serve({
				login,
				other: (request) =>
					request.url === '/api/health' ? { status: 200, data: { status: 'up' } } : UNAUTHORIZED
			});

		it('says why the email and password gave no session', async () => {
			serveWithHealth(() => ({ status: 401, data: { statusCode: 401, message: 'Wrong email or password' } }));
			const { apiClient } = await startServerSignedIn();

			const test = await apiClient.testConnection();

			expect(test.success).toBe(false);
			expect(test.error).toBe(
				'Health check passed but authentication failed: The MCP server is not signed in to the Gauzy API: ' +
					'the sign-in with GAUZY_AUTH_EMAIL and GAUZY_AUTH_PASSWORD failed ' +
					'(Request failed with status code 401: Wrong email or password)'
			);
			expect(test.error).not.toContain(OPERATOR.password);
		});

		it('says why GAUZY_API_TOKEN gave no session', async () => {
			mockEnvironment.auth = { autoLogin: true, email: '', password: '', apiToken: API_TOKEN };
			serve({
				exchange: () => UNAUTHORIZED,
				other: (request) => (request.url === '/api/health' ? { status: 200 } : UNAUTHORIZED)
			});
			const { apiClient } = await startServerSignedIn();

			const test = await apiClient.testConnection();

			expect(test.error).toContain('Health check passed but authentication failed: ');
			expect(test.error).toContain('Create a new token in Settings > API Tokens');
			expect(test.error).not.toContain(API_TOKEN);
		});

		it('says that no sign-in is configured when none is', async () => {
			mockEnvironment.auth = { autoLogin: true, email: '', password: '', apiToken: '' };
			serveWithHealth(() => UNAUTHORIZED);
			const { apiClient } = await startServerSignedIn();

			const test = await apiClient.testConnection();

			expect(test.error).toBe(
				'Health check passed but authentication failed: no sign-in is configured: set GAUZY_API_TOKEN, ' +
					'or GAUZY_AUTH_EMAIL and GAUZY_AUTH_PASSWORD'
			);
		});

		it('CONTROL: gives a caller from elsewhere no reason of the configured sign-in', async () => {
			serveWithHealth(() => ({ status: 401, data: { statusCode: 401, message: 'Wrong email or password' } }));
			const { apiClient, runWithAuthKey } = await startServerSignedIn();

			const test = await runWithAuthKey('session-remote', () => apiClient.testConnection(), {
				sharesAutoLogin: false
			});

			expect(test.success).toBe(false);
			expect(test.error).not.toContain('Wrong email or password');
			expect(test.error).not.toContain('undefined');
			expect(callsTo('/api/auth/login')).toHaveLength(1);
		});
	});

	describe('a token refresh', () => {
		it('holds the requests issued while it is in flight, and refreshes once', async () => {
			// Inside the ten seconds the client keeps in hand, so expired already
			const expiring = accessToken('expiring', 5);
			const refreshed = accessToken('refreshed');
			const refresh = heldAnswer();
			serve({ login: () => signedIn(expiring), refresh: () => refresh.reply });
			const { apiClient } = await startServerSignedIn();

			// The first request starts the refresh; the second is issued with it, the third once it is in flight
			const together = [apiClient.get(TIMER_STATUS), apiClient.get(TIMER_STATUS)].map(outcomeOf);
			await turns();
			const later = outcomeOf(apiClient.get(TIMER_STATUS));
			await turns();
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);

			refresh.give({ status: 200, data: { token: refreshed, refresh_token: 'refresh-2' } });

			expect(await Promise.all([...together, later])).toEqual([RUNNING, RUNNING, RUNNING]);
			expect(callsTo('/api/auth/refresh-token')).toHaveLength(1);
			expect(tokensSentTo(TIMER_STATUS)).toEqual(Array(3).fill(`Bearer ${refreshed}`));
		});

		it('does not have the requests that waited for a refresh that failed each try it again in turn', async () => {
			const expiring = accessToken('expiring', 5);
			const refresh = heldAnswer();
			serve({
				login: () => signedIn(expiring),
				refresh: () => refresh.reply,
				// A route that asks for no token: no 401 follows, and with it no refresh of the 401 handler
				other: () => ({ status: 200, data: RUNNING })
			});
			const { apiClient } = await startServerSignedIn();

			const requests = [1, 2, 3].map(() => outcomeOf(apiClient.get(TIMER_STATUS)));
			await turns();
			refresh.give(UNAUTHORIZED);

			expect(await Promise.all(requests)).toEqual([RUNNING, RUNNING, RUNNING]);
			expect(callsTo('/api/auth/refresh-token')).toHaveLength(1);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([undefined, undefined, undefined]);
		});
	});

	describe('a token the API refuses', () => {
		it('sends again, with the token the refresh gives, a request refused while another one refreshes it', async () => {
			const refused = accessToken('refused');
			const refreshed = accessToken('refreshed');
			const refresh = heldAnswer();
			serve({
				login: () => signedIn(refused),
				refresh: () => refresh.reply,
				// The API no longer takes the token the client signed in with, though it has not expired
				other: (request) =>
					request.authorization === `Bearer ${refreshed}` ? { status: 200, data: RUNNING } : UNAUTHORIZED
			});
			const { apiClient } = await startServerSignedIn();

			// Both leave with the same token and are refused: the first refusal starts a refresh, the second finds it
			// in flight
			const requests = [apiClient.get(TIMER_STATUS), apiClient.get(TIMER_STATUS)].map(outcomeOf);
			await turns();
			expect(tokensSentTo(TIMER_STATUS)).toEqual([`Bearer ${refused}`, `Bearer ${refused}`]);

			refresh.give({ status: 200, data: { token: refreshed, refresh_token: 'refresh-2' } });

			expect(await Promise.all(requests)).toEqual([RUNNING, RUNNING]);
			expect(callsTo('/api/auth/refresh-token')).toHaveLength(1);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([
				`Bearer ${refused}`,
				`Bearer ${refused}`,
				`Bearer ${refreshed}`,
				`Bearer ${refreshed}`
			]);
		});

		it('sends a request again once only after a refresh, when the API refuses the new token too', async () => {
			const signedInWith = accessToken('signed-in');
			const renewedTokens: string[] = [];
			serve({
				login: () => signedIn(signedInWith),
				// Each refresh gives a new token, up to a bound that stops a client which would retry without end
				refresh: () => {
					if (renewedTokens.length >= 5) {
						return UNAUTHORIZED;
					}
					const token = accessToken(`renewed-${renewedTokens.length + 1}`);
					renewedTokens.push(token);
					return { status: 200, data: { token, refresh_token: `refresh-${renewedTokens.length + 1}` } };
				},
				// A route that refuses every token
				other: () => UNAUTHORIZED
			});
			const { apiClient } = await startServerSignedIn();

			const failure = (await outcomeOf(apiClient.get<never>(TIMER_STATUS))) as AxiosError;

			expect(failure.response?.status).toBe(401);
			expect(callsTo('/api/auth/refresh-token')).toHaveLength(1);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([`Bearer ${signedInWith}`, `Bearer ${renewedTokens[0]}`]);
		});
	});

	describe('a sign-in or a refresh that does not end', () => {
		it('sends the request after the time a request may take, and says the sign-in was still in flight', async () => {
			mockEnvironment.apiTimeout = 60;
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { apiClient } = startServer();
			const issuedAt = Date.now();

			const failure = (await outcomeOf(apiClient.get<never>(TIMER_STATUS))) as AxiosError;

			expect(Date.now() - issuedAt).toBeGreaterThanOrEqual(50);
			expect(failure.response?.status).toBe(401);
			expect(failure.message).toContain('still in progress after 60 ms');
			expect(tokensSentTo(TIMER_STATUS)).toEqual([undefined]);

			signIn.give(signedIn(accessToken('operator')));
			await turns();
		});

		it('holds a request no longer for the refresh it starts itself', async () => {
			mockEnvironment.apiTimeout = 60;
			const refresh = heldAnswer();
			serve({ login: () => signedIn(accessToken('expiring', 5)), refresh: () => refresh.reply });
			const { apiClient } = await startServerSignedIn();
			const issuedAt = Date.now();

			const failure = (await outcomeOf(apiClient.get<never>(TIMER_STATUS))) as AxiosError;

			expect(Date.now() - issuedAt).toBeGreaterThanOrEqual(50);
			expect(failure.response?.status).toBe(401);
			expect(failure.message).toContain('still in progress after 60 ms');
			expect(callsTo('/api/auth/refresh-token')).toHaveLength(1);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([undefined]);

			refresh.give(UNAUTHORIZED);
			await turns();
		});
	});

	describe('over HTTP and WebSocket', () => {
		it('holds a caller on this machine without a login of its own, which acts as the auto-login account', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { apiClient, runWithAuthKey } = startServer();

			const answer = runWithAuthKey('session-local', () => outcomeOf(apiClient.get(TIMER_STATUS)), {
				sharesAutoLogin: true
			});
			await turns();
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);

			const token = accessToken('operator');
			signIn.give(signedIn(token));

			expect(await answer).toEqual(RUNNING);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([`Bearer ${token}`]);
		});

		it('CONTROL: does not hold a caller from elsewhere, and gives it neither the token nor the reason', async () => {
			const signIn = heldAnswer();
			serve({ login: () => signIn.reply });
			const { apiClient, runWithAuthKey } = startServer();

			const failure = (await runWithAuthKey(
				'session-remote',
				() => outcomeOf(apiClient.get<never>(TIMER_STATUS)),
				{ sharesAutoLogin: false }
			)) as AxiosError;

			expect(failure.response?.status).toBe(401);
			expect(failure.message).toBe('Request failed with status code 401');
			expect(tokensSentTo(TIMER_STATUS)).toEqual([undefined]);

			signIn.give(UNAUTHORIZED);
			await turns();
			const afterItFailed = (await runWithAuthKey(
				'session-remote',
				() => outcomeOf(apiClient.get<never>(TIMER_STATUS)),
				{ sharesAutoLogin: false }
			)) as AxiosError;
			expect(afterItFailed.message).toBe('Request failed with status code 401');
		});

		it("sends a session's request with its own token when its own sign-in is in flight, not as the auto-login account", async () => {
			const operatorToken = accessToken('operator');
			const linaToken = accessToken('lina');
			const linaSignIn = heldAnswer();
			serve({
				login: (request) => (request.body?.email === LINA.email ? linaSignIn.reply : signedIn(operatorToken))
			});
			const { apiClient, runWithAuthKey } = await startServerSignedIn();

			const answer = runWithAuthKey(
				'session-lina',
				() => {
					void apiClient.login(LINA.email, LINA.password);
					return outcomeOf(apiClient.get(TIMER_STATUS));
				},
				{ sharesAutoLogin: true }
			);
			await turns();
			expect(callsTo(TIMER_STATUS)).toHaveLength(0);

			linaSignIn.give(signedIn(linaToken));

			expect(await answer).toEqual(RUNNING);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([`Bearer ${linaToken}`]);
		});

		it('CONTROL: does not hold a session with a login of its own for the sign-in of the auto-login account', async () => {
			const linaToken = accessToken('lina');
			const operatorSignIn = heldAnswer();
			serve({
				login: (request) => (request.body?.email === LINA.email ? signedIn(linaToken) : operatorSignIn.reply)
			});
			const { apiClient, runWithAuthKey } = startServer();

			const answer = await runWithAuthKey(
				'session-lina',
				async () => {
					await apiClient.login(LINA.email, LINA.password);
					return outcomeOf(apiClient.get(TIMER_STATUS));
				},
				{ sharesAutoLogin: true }
			);

			expect(answer).toEqual(RUNNING);
			expect(tokensSentTo(TIMER_STATUS)).toEqual([`Bearer ${linaToken}`]);

			operatorSignIn.give(signedIn(accessToken('operator')));
			await turns();
		});
	});
});
