import { resolveBullConnection } from './resolve-bull-connection';

const REDIS_KEYS = ['REDIS_URL', 'REDIS_HOST', 'REDIS_PORT', 'REDIS_USER', 'REDIS_PASSWORD', 'REDIS_TLS'];

/** The connection of the queues and of the GraphQL subscription events, whose client takes credentials as options. */
describe('resolveBullConnection', () => {
	const PASSWORD = 'p@ss:w/rd#1%';
	let saved: Record<string, string | undefined>;

	beforeEach(() => {
		saved = Object.fromEntries(REDIS_KEYS.map((key) => [key, process.env[key]]));
		REDIS_KEYS.forEach((key) => delete process.env[key]);
	});

	afterEach(() => {
		REDIS_KEYS.forEach((key) => {
			if (saved[key] === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = saved[key];
			}
		});
	});

	it('returns a stated connection as it is', () => {
		const connection = { host: 'stated.internal', port: 6390 };
		process.env['REDIS_URL'] = 'redis://cache.internal:6379';

		expect(resolveBullConnection(connection)).toBe(connection);
	});

	it('connects to the local Redis without any setting', () => {
		expect(resolveBullConnection()).toEqual({ host: '127.0.0.1', port: 6379 });
	});

	it('reads a URL with plain credentials, a database and TLS', () => {
		process.env['REDIS_URL'] = 'rediss://default:secret@cache.internal:6380/5';

		expect(resolveBullConnection()).toEqual({
			host: 'cache.internal',
			port: 6380,
			username: 'default',
			password: 'secret',
			db: 5,
			tls: {}
		});
	});

	it('decodes the credentials of a URL', () => {
		process.env['REDIS_URL'] = `redis://app%40team:${encodeURIComponent(PASSWORD)}@cache.internal:6379`;

		expect(resolveBullConnection()).toEqual({
			host: 'cache.internal',
			port: 6379,
			username: 'app@team',
			password: PASSWORD
		});
	});

	it('reads a URL with a password and no user name', () => {
		process.env['REDIS_URL'] = 'redis://:p%40ss@cache.internal:6379';

		expect(resolveBullConnection()).toEqual({ host: 'cache.internal', port: 6379, password: 'p@ss' });
	});

	it('keeps a password that is not valid percent-encoding as it is', () => {
		process.env['REDIS_URL'] = 'redis://:100%@cache.internal:6379';

		expect(resolveBullConnection()).toMatchObject({ password: '100%' });
	});

	it('takes the credentials of a URL from the URL alone', () => {
		process.env['REDIS_URL'] = 'redis://cache.internal:6379';
		process.env['REDIS_USER'] = 'default';
		process.env['REDIS_PASSWORD'] = PASSWORD;

		expect(resolveBullConnection()).toEqual({ host: 'cache.internal', port: 6379 });
	});

	it('passes separate settings on without decoding them', () => {
		process.env['REDIS_HOST'] = 'cache.internal';
		process.env['REDIS_PORT'] = '6381';
		process.env['REDIS_USER'] = 'app%40team';
		process.env['REDIS_PASSWORD'] = PASSWORD;
		process.env['REDIS_TLS'] = 'true';

		expect(resolveBullConnection()).toEqual({
			host: 'cache.internal',
			port: 6381,
			username: 'app%40team',
			password: PASSWORD,
			tls: {}
		});
	});
});
