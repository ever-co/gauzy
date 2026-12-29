import { buildRedisUrl, resolveRedisCredentials } from './redis-connection';

/** Every character that means something in the user part of a URL, and a `%` that starts no valid sequence. */
const PASSWORD = 'p@ss:w/rd#1%';
const USER = 'app@team:1/a?b#c';

const HOST = { REDIS_HOST: 'cache.internal', REDIS_PORT: '6379' };

describe('buildRedisUrl', () => {
	it('builds a URL without credentials from the host and the port', () => {
		expect(buildRedisUrl({ ...HOST })).toBe('redis://cache.internal:6379');
	});

	it('leaves plain credentials exactly as they are', () => {
		expect(buildRedisUrl({ ...HOST, REDIS_USER: 'default', REDIS_PASSWORD: 'Plain-pass_word.1~!*' })).toBe(
			'redis://default:Plain-pass_word.1~!*@cache.internal:6379'
		);
	});

	it('encodes special characters, so that the URL still names the same host and the same credentials', () => {
		const url = buildRedisUrl({ ...HOST, REDIS_USER: USER, REDIS_PASSWORD: PASSWORD });

		expect(url).toBe('redis://app%40team%3A1%2Fa%3Fb%23c:p%40ss%3Aw%2Frd%231%25@cache.internal:6379');

		const parsed = new URL(url as string);
		expect(parsed.hostname).toBe('cache.internal');
		expect(parsed.port).toBe('6379');
		expect(decodeURIComponent(parsed.username)).toBe(USER);
		expect(decodeURIComponent(parsed.password)).toBe(PASSWORD);
	});

	it('takes a password that looks percent-encoded literally', () => {
		const url = buildRedisUrl({ ...HOST, REDIS_PASSWORD: 'p%40ss' });

		expect(decodeURIComponent(new URL(url as string).password)).toBe('p%40ss');
	});

	it.each([undefined, ''])('sends a password without a user name (user name: %p)', (REDIS_USER) => {
		expect(buildRedisUrl({ ...HOST, REDIS_USER, REDIS_PASSWORD: 'secret' })).toBe(
			'redis://:secret@cache.internal:6379'
		);
	});

	it('puts no credentials in the URL for a user name without a password', () => {
		expect(buildRedisUrl({ ...HOST, REDIS_USER: 'default' })).toBe('redis://cache.internal:6379');
	});

	it('uses rediss:// only when TLS is switched on', () => {
		expect(buildRedisUrl({ ...HOST, REDIS_TLS: 'true' })).toBe('rediss://cache.internal:6379');
		expect(buildRedisUrl({ ...HOST, REDIS_TLS: 'false' })).toBe('redis://cache.internal:6379');
	});

	it('returns a stated REDIS_URL exactly as given, whatever the other settings say', () => {
		const REDIS_URL = 'redis://user:p%40ss%@other.internal:6380/5';

		expect(
			buildRedisUrl({ ...HOST, REDIS_URL, REDIS_USER: USER, REDIS_PASSWORD: PASSWORD, REDIS_TLS: 'true' })
		).toBe(REDIS_URL);
	});

	it('returns nothing without a URL and without both a host and a port', () => {
		expect(buildRedisUrl({})).toBeUndefined();
		expect(buildRedisUrl({ REDIS_HOST: 'cache.internal', REDIS_PORT: '' })).toBeUndefined();
		expect(buildRedisUrl({ REDIS_PORT: '6379' })).toBeUndefined();
	});
});

describe('resolveRedisCredentials', () => {
	it('returns plain credentials unchanged', () => {
		expect(resolveRedisCredentials(new URL('redis://default:secret@cache.internal:6379'))).toEqual({
			username: 'default',
			password: 'secret'
		});
	});

	it('decodes the credentials of a URL', () => {
		const url = buildRedisUrl({ ...HOST, REDIS_USER: USER, REDIS_PASSWORD: PASSWORD });

		expect(resolveRedisCredentials(new URL(url as string))).toEqual({ username: USER, password: PASSWORD });
	});

	it('keeps a credential that is not valid percent-encoding as it is', () => {
		expect(resolveRedisCredentials(new URL('redis://us%zz:100%@cache.internal:6379'))).toEqual({
			username: 'us%zz',
			password: '100%'
		});
	});

	it('takes what the URL leaves out from the settings, without decoding it', () => {
		const settings = { REDIS_USER: 'team%41', REDIS_PASSWORD: 'p%40ss' };

		expect(resolveRedisCredentials(new URL('redis://cache.internal:6379'), settings)).toEqual({
			username: 'team%41',
			password: 'p%40ss'
		});
		expect(resolveRedisCredentials(new URL('redis://:fromUrl@cache.internal:6379'), settings)).toEqual({
			username: 'team%41',
			password: 'fromUrl'
		});
	});

	it('reports an empty setting as not set, so that the default user is used', () => {
		expect(
			resolveRedisCredentials(new URL('redis://cache.internal:6379'), {
				REDIS_USER: '',
				REDIS_PASSWORD: 'secret'
			})
		).toEqual({ username: undefined, password: 'secret' });
		expect(resolveRedisCredentials(new URL('redis://cache.internal:6379'))).toEqual({
			username: undefined,
			password: undefined
		});
	});
});
