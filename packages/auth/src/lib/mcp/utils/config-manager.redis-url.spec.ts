import { ConfigManager } from './config-manager';

const KEYS = ['REDIS_ENABLED', 'REDIS_URL', 'REDIS_HOST', 'REDIS_PORT', 'REDIS_USER', 'REDIS_PASSWORD', 'REDIS_TLS'];

/** The Redis the sessions of the authorization server are stored in. */
describe('ConfigManager Redis URL', () => {
	let saved: Record<string, string | undefined>;

	beforeEach(() => {
		saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
		KEYS.forEach((key) => delete process.env[key]);
		process.env.REDIS_ENABLED = 'true';
	});

	afterEach(() => {
		KEYS.forEach((key) => {
			if (saved[key] === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = saved[key];
			}
		});
		jest.restoreAllMocks();
	});

	/** A manager that reads the environment again: the shared one reads it only once. */
	const redisUrl = () => {
		const manager: ConfigManager = new (ConfigManager as any)();
		return manager.getOAuthServerConfig().redisUrl;
	};

	it('encodes a user name and a password with special characters', () => {
		process.env.REDIS_HOST = 'cache.internal';
		process.env.REDIS_PORT = '6379';
		process.env.REDIS_USER = 'app@team';
		process.env.REDIS_PASSWORD = 'p@ss:w/rd#1%';

		expect(redisUrl()).toBe('redis://app%40team:p%40ss%3Aw%2Frd%231%25@cache.internal:6379');
	});

	it('keeps a password without a user name', () => {
		process.env.REDIS_HOST = 'cache.internal';
		process.env.REDIS_PORT = '6380';
		process.env.REDIS_PASSWORD = 'secret';
		process.env.REDIS_TLS = 'true';

		expect(redisUrl()).toBe('rediss://:secret@cache.internal:6380');
	});

	it('uses a stated REDIS_URL exactly as given', () => {
		process.env.REDIS_URL = 'redis://app:p%40ss@cache.internal:6379/3';
		process.env.REDIS_PASSWORD = 'ignored';

		expect(redisUrl()).toBe('redis://app:p%40ss@cache.internal:6379/3');
	});

	it('has no URL, and says why, without a host and a port', () => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

		expect(redisUrl()).toBeUndefined();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('Redis will not be used'));
	});

	it('has no URL while Redis is switched off', () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		process.env.REDIS_ENABLED = 'false';
		process.env.REDIS_URL = 'redis://cache.internal:6379';

		expect(redisUrl()).toBeUndefined();
	});
});
