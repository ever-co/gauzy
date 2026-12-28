import { ConnectionOptions } from 'bullmq';

export function resolveBullConnection(connection?: ConnectionOptions): ConnectionOptions {
	if (connection) {
		return connection;
	}

	if (process.env['REDIS_URL']) {
		return parseRedisUrl(process.env['REDIS_URL']);
	}

	return {
		host: process.env['REDIS_HOST'] || '127.0.0.1',
		port: parsePort(process.env['REDIS_PORT'], 6379),
		username: process.env['REDIS_USER'] || undefined,
		password: process.env['REDIS_PASSWORD'] || undefined,
		...(process.env['REDIS_TLS'] === 'true' ? { tls: {} } : {})
	};
}

function parseRedisUrl(redisUrl: string): ConnectionOptions {
	const parsed = new URL(redisUrl);
	const isTls = parsed.protocol === 'rediss:' || process.env['REDIS_TLS'] === 'true';

	// Extract database index from URL path (e.g., redis://host:6379/5 → db: 5)
	const dbPath = parsed.pathname?.replace('/', '');
	const db = dbPath ? Number.parseInt(dbPath, 10) : undefined;

	return {
		host: parsed.hostname,
		port: parsePort(parsed.port, 6379),
		username: decodeCredential(parsed.username) || undefined,
		password: decodeCredential(parsed.password) || undefined,
		...(db !== undefined && Number.isFinite(db) && db >= 0 ? { db } : {}),
		...(isTls ? { tls: {} } : {})
	};
}

/**
 * Decodes a credential of a parsed URL, which keeps it percent-encoded: the queue client sends it to Redis exactly as
 * it receives it. One that is not valid percent-encoding is kept as it is instead of throwing.
 */
function decodeCredential(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function parsePort(value: string | undefined, fallback: number): number {
	const parsed = Number.parseInt(value ?? '', 10);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		return fallback;
	}
	return parsed;
}
