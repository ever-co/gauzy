/**
 * The service imports only entity classes and the password hasher from `@gauzy/core`; stand-ins keep the
 * whole core module (and its entity graph) out of this spec.
 */
jest.mock('@gauzy/core', () => ({
	Employee: class Employee {},
	User: class User {},
	PasswordHashService: class PasswordHashService {}
}));
jest.mock('@gauzy/auth', () => ({ OAuth2AuthorizationServer: jest.fn() }));

import { OAuth2AuthorizationServer } from '@gauzy/auth';
import { McpOAuthService } from './mcp-oauth.service';

const KEYS = [
	'MCP_AUTH_SESSION_SECRET',
	'REDIS_ENABLED',
	'REDIS_URL',
	'REDIS_HOST',
	'REDIS_PORT',
	'REDIS_USER',
	'REDIS_PASSWORD',
	'REDIS_TLS'
];

/** The Redis the sessions of the authorization server are stored in. */
describe('McpOAuthService — Redis URL', () => {
	let saved: Record<string, string | undefined>;

	beforeEach(() => {
		saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
		KEYS.forEach((key) => delete process.env[key]);
		process.env.REDIS_ENABLED = 'true';
		process.env.MCP_AUTH_SESSION_SECRET = 'a-session-secret-for-this-test';
		(OAuth2AuthorizationServer as unknown as jest.Mock).mockReset();
	});

	afterEach(() => {
		KEYS.forEach((key) => {
			if (saved[key] === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = saved[key];
			}
		});
	});

	/** The Redis URL the authorization server is created with. */
	function redisUrl(): string | undefined {
		new McpOAuthService({} as any);
		return (OAuth2AuthorizationServer as unknown as jest.Mock).mock.calls[0][0].redisUrl;
	}

	it('encodes a user name and a password with special characters', () => {
		process.env.REDIS_HOST = 'cache.internal';
		process.env.REDIS_PORT = '6379';
		process.env.REDIS_USER = 'app@team';
		process.env.REDIS_PASSWORD = 'p@ss:w/rd#1%';

		expect(redisUrl()).toBe('redis://app%40team:p%40ss%3Aw%2Frd%231%25@cache.internal:6379');
	});

	it('keeps a password without a user name', () => {
		process.env.REDIS_HOST = 'cache.internal';
		process.env.REDIS_PORT = '6379';
		process.env.REDIS_PASSWORD = 'secret';

		expect(redisUrl()).toBe('redis://:secret@cache.internal:6379');
	});

	it('uses a stated REDIS_URL exactly as given', () => {
		process.env.REDIS_URL = 'rediss://app:p%40ss@cache.internal:6380';

		expect(redisUrl()).toBe('rediss://app:p%40ss@cache.internal:6380');
	});
});
