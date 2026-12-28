/**
 * The settings that describe a Redis connection, named as the environment variables that carry them.
 * `process.env` can be passed as it is.
 */
export interface RedisConnectionSettings {
	/** A complete connection URL. It wins over every other setting. */
	REDIS_URL?: string;
	REDIS_HOST?: string;
	REDIS_PORT?: string;
	/** The user name as it is, not percent-encoded. */
	REDIS_USER?: string;
	/** The password as it is, not percent-encoded. */
	REDIS_PASSWORD?: string;
	/** `true` connects over TLS (`rediss://`). */
	REDIS_TLS?: string;
	[name: string]: string | undefined;
}

/**
 * Builds the URL of a Redis connection.
 *
 * A stated `REDIS_URL` is returned exactly as given. Otherwise the URL is put together from the host, the port and
 * the credentials. Both credentials are percent-encoded, because characters such as `@`, `:`, `/`, `#` and `%` have a
 * meaning of their own in a URL: left as they are, they can break it or change the password that Redis receives. A
 * password without a user name is sent for the default user (`redis://:password@host:6379`).
 *
 * The result carries the password, so it must never be logged as it is.
 *
 * @param settings - The connection settings, usually `process.env`.
 * @returns The URL, or `undefined` when there is neither a URL nor both a host and a port.
 *
 * @example
 * ```typescript
 * buildRedisUrl({ REDIS_HOST: 'cache', REDIS_PORT: '6379' }); // 'redis://cache:6379'
 * buildRedisUrl({ REDIS_HOST: 'cache', REDIS_PORT: '6379', REDIS_PASSWORD: 'a/b' }); // 'redis://:a%2Fb@cache:6379'
 * ```
 */
export function buildRedisUrl(settings: RedisConnectionSettings): string | undefined {
	const { REDIS_URL, REDIS_HOST, REDIS_PORT, REDIS_USER, REDIS_PASSWORD, REDIS_TLS } = settings;

	if (REDIS_URL) {
		return REDIS_URL;
	}

	if (!REDIS_HOST || !REDIS_PORT) {
		return undefined;
	}

	const protocol = REDIS_TLS === 'true' ? 'rediss' : 'redis';
	const credentials = REDIS_PASSWORD
		? `${encodeURIComponent(REDIS_USER || '')}:${encodeURIComponent(REDIS_PASSWORD)}@`
		: '';

	return `${protocol}://${credentials}${REDIS_HOST}:${REDIS_PORT}`;
}

/**
 * The user name and password of a Redis connection, for a client that takes them as options of their own.
 *
 * A parsed URL keeps its credentials percent-encoded, so they are decoded here: a client sends an option to Redis
 * exactly as it receives it. A credential the URL does not carry is taken from the settings, where it is not encoded.
 *
 * @param url - The parsed connection URL.
 * @param settings - The settings to fall back on. Leave them out to read the URL alone.
 * @returns The credentials, each `undefined` when it is not set.
 */
export function resolveRedisCredentials(
	url: { username: string; password: string },
	settings: RedisConnectionSettings = {}
): { username: string | undefined; password: string | undefined } {
	return {
		username: decodeCredential(url.username) || settings.REDIS_USER || undefined,
		password: decodeCredential(url.password) || settings.REDIS_PASSWORD || undefined
	};
}

/** Decodes a credential of a URL. One that is not valid percent-encoding is kept as it is instead of throwing. */
function decodeCredential(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}
