import * as expressSession from 'express-session';
import { createClient } from 'redis';
import { captureBootLogs, REDIS_ENV_KEYS } from '../core/testing/boot-logging/boot-log.fixtures';
import { configureRedisSession } from './redis-store';

jest.mock('redis', () => ({ createClient: jest.fn() }));
jest.mock('connect-redis', () => ({ __esModule: true, RedisStore: jest.fn() }));
jest.mock('express-session', () => jest.fn(() => jest.fn()));
jest.mock('@gauzy/config', () => ({
	environment: { production: false, EXPRESS_SESSION_SECRET: 'test-session-secret' }
}));

/**
 * The session store used to print the full `REDIS_URL`, password included, to stdout at boot -
 * where anyone with `kubectl logs` access could read it. The line is kept for diagnostics but
 * must now carry the host and port only.
 */
describe('configureRedisSession boot logging', () => {
	const SECRET = 'dummy-session-store-password';
	const logs = captureBootLogs(REDIS_ENV_KEYS);

	beforeEach(() => {
		(createClient as jest.Mock).mockReset().mockReturnValue({
			on: jest.fn().mockReturnThis(),
			connect: jest.fn().mockResolvedValue(undefined),
			ping: jest.fn().mockResolvedValue('PONG')
		});
	});

	it('logs the Redis host and port from REDIS_URL but never its password', async () => {
		process.env.REDIS_ENABLED = 'true';
		process.env.REDIS_URL = `redis://:${SECRET}@192.168.1.174:6380`;
		const app = { use: jest.fn() };

		await configureRedisSession(app);

		// The client must still receive the real credential - only the log line is redacted.
		expect(createClient).toHaveBeenCalledTimes(1);
		expect((createClient as jest.Mock).mock.calls[0][0]).toMatchObject({ password: SECRET });
		expect(app.use).toHaveBeenCalledTimes(1);

		// Control: the diagnostic line is still emitted, so the absence check below is meaningful.
		expect(logs.lines).toContain('REDIS_URL:  redis://:***@192.168.1.174:6380');
		expect(logs.lines.join('\n')).not.toContain(SECRET);
	});

	it('never logs the password through the error path when REDIS_URL is malformed', async () => {
		process.env.REDIS_ENABLED = 'true';
		// A space in the host makes new URL() throw ERR_INVALID_URL, which carries the whole URL on error.input.
		process.env.REDIS_URL = `redis://:${SECRET}@bad host:6380`;
		const app = { use: jest.fn() };

		await configureRedisSession(app);

		// Falls back to the in-memory session store.
		expect(createClient).not.toHaveBeenCalled();
		expect(app.use).toHaveBeenCalledTimes(1);
		// Control: the error really was logged, so the absence check below is meaningful.
		expect(logs.lines.some((line) => line.startsWith('Failed to initialize Redis session store:'))).toBe(true);
		expect(logs.lines.join('\n')).not.toContain(SECRET);
	});
});

/**
 * The URL used to be put together from the raw user name and password, so a password with a character that means
 * something in a URL (such as `/` or `#`) broke it: the sessions fell back to the memory of one process.
 */
describe('configureRedisSession credentials', () => {
	const PASSWORD = 'p@ss:w/rd#1%';
	const ENCODED_PASSWORD = 'p%40ss%3Aw%2Frd%231%25';
	const logs = captureBootLogs(REDIS_ENV_KEYS);

	beforeEach(() => {
		(createClient as jest.Mock).mockReset().mockReturnValue({
			on: jest.fn().mockReturnThis(),
			connect: jest.fn().mockResolvedValue(undefined),
			ping: jest.fn().mockResolvedValue('PONG')
		});
		(expressSession as unknown as jest.Mock).mockClear();
		process.env.REDIS_ENABLED = 'true';
	});

	/** The options the sessions were configured with, once. */
	const sessionOptions = () => {
		expect(expressSession).toHaveBeenCalledTimes(1);
		return (expressSession as unknown as jest.Mock).mock.calls[0][0];
	};

	/** Configures the sessions, which must be kept in Redis, and returns the options its client was created with. */
	const clientOptions = async () => {
		await configureRedisSession({ use: jest.fn() });
		expect(sessionOptions().store).toBeDefined();
		expect(createClient).toHaveBeenCalledTimes(1);
		return (createClient as jest.Mock).mock.calls[0][0];
	};

	const useHost = () => {
		process.env.REDIS_HOST = 'cache.internal';
		process.env.REDIS_PORT = '6379';
	};

	it('sends credentials with special characters as they are, and never logs the password', async () => {
		useHost();
		process.env.REDIS_USER = 'app@team';
		process.env.REDIS_PASSWORD = PASSWORD;

		// The client decodes the credentials of the URL, and takes the separate options as they are.
		expect(await clientOptions()).toMatchObject({
			url: `redis://app%40team:${ENCODED_PASSWORD}@cache.internal:6379`,
			username: 'app@team',
			password: PASSWORD,
			socket: { host: 'cache.internal', port: 6379 }
		});
		expect(logs.lines).toContain('REDIS_URL:  redis://app%40team:***@cache.internal:6379');
		expect(logs.lines.join('\n')).not.toContain(PASSWORD);
		expect(logs.lines.join('\n')).not.toContain(ENCODED_PASSWORD);
	});

	it('sends a password without a user name for the default user', async () => {
		useHost();
		process.env.REDIS_USER = '';
		process.env.REDIS_PASSWORD = PASSWORD;

		expect(await clientOptions()).toMatchObject({
			url: `redis://:${ENCODED_PASSWORD}@cache.internal:6379`,
			username: undefined,
			password: PASSWORD
		});
	});

	it.each([undefined, ''])(
		'keeps the sessions in Redis on the default port without REDIS_PORT (%p)',
		async (port) => {
			process.env.REDIS_HOST = 'cache.internal';
			if (port !== undefined) process.env.REDIS_PORT = port;
			process.env.REDIS_USER = 'default';
			process.env.REDIS_PASSWORD = PASSWORD;

			expect(await clientOptions()).toMatchObject({
				username: 'default',
				password: PASSWORD,
				socket: { host: 'cache.internal', port: 6379 }
			});
		}
	);

	it('decodes the credentials of REDIS_URL and passes the URL on as given', async () => {
		const url = `redis://app:${ENCODED_PASSWORD}@cache.internal:6380`;
		process.env.REDIS_URL = url;

		expect(await clientOptions()).toMatchObject({ url, username: 'app', password: PASSWORD });
	});

	it('falls back to the in-memory store when neither a URL nor a host is configured', async () => {
		const app = { use: jest.fn() };

		await configureRedisSession(app);

		expect(createClient).not.toHaveBeenCalled();
		expect(app.use).toHaveBeenCalledTimes(1);
		expect(sessionOptions().store).toBeUndefined();
		expect(logs.lines.some((line) => line.startsWith('Failed to initialize Redis session store:'))).toBe(true);
	});
});
