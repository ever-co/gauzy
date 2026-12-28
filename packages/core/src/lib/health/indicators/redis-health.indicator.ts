import { Injectable } from '@nestjs/common';
import { HealthIndicatorResult } from '@nestjs/terminus';
import { v4 as uuid } from 'uuid';
import { createClient, type RedisClientOptions } from 'redis';
import { buildRedisUrl, resolveRedisCredentials } from '@gauzy/utils';
import { redactUrlCredentials, redactUrlErrorInput } from '../../core/util/redact-credentials';

@Injectable()
export class RedisHealthIndicator {
	// Redis Client
	private _client: any;

	constructor() {
		// Start Redis asynchronously
		// (no need to wait for it to finish, we just need to start it once and let it run in the background)
		this.startRedis();
	}

	/**
	 * @param {string} key - The service key to check (e.g., 'redis').
	 * @param {boolean} isHealthy - Whether the service is healthy.
	 * @param {Record<string, any>} data - Additional data to include in the result.
	 * @returns {HealthIndicatorResult} - The health check result.
	 */
	private getStatus(
		key: string,
		isHealthy: boolean,
		data: Record<string, any> = {}
	): HealthIndicatorResult {
		return {
			[key]: {
				status: isHealthy ? 'up' : 'down',
				...data
			}
		};
	}

	/**
	 * Checks the health status of a specified service.
	 *
	 * @param {string} key - The service key to check (e.g., 'redis').
	 * @returns {Promise<HealthIndicatorResult>} - A promise resolving to the health check result.
	 *
	 * @throws {HealthCheckError} - Throws an error if the health check fails.
	 *
	 * @description
	 * This method checks the health status of Redis. If the key is 'redis', it verifies whether Redis
	 * is accessible by calling `checkRedis()`. If the check fails, it throws a `HealthCheckError`.
	 */
	async isHealthy(key: string): Promise<HealthIndicatorResult> {
		if (key === 'redis') {
			const isHealthy = await this.checkRedis();

			const result = this.getStatus(key, isHealthy);

			if (isHealthy) {
				return result;
			}

			throw new Error(`Redis health check failed: ${JSON.stringify(result)}`);
		}

		throw new Error(`Invalid key for redis health check: ${key}`);
	}

	/**
	 * Starts a Redis client for health checks.
	 *
	 * @returns {Promise<boolean>} - A promise resolving to `true` if Redis is successfully connected, otherwise `false`.
	 *
	 * @description
	 * This method initializes a Redis connection based on environment variables.
	 * If Redis is enabled (`REDIS_ENABLED` is `'true'`), it constructs the connection URL,
	 * parses authentication details, and attempts to connect using a Redis client.
	 *
	 * @throws {Error} - Logs errors if Redis connection fails.
	 *
	 * @example
	 * ```ts
	 * const isRedisConnected = await this.startRedis();
	 * console.log(isRedisConnected ? 'Redis is healthy' : 'Redis is not available');
	 * ```
	 */
	private async startRedis(): Promise<boolean> {
		if (process.env.REDIS_ENABLED !== 'true') {
			console.log('Redis Health Client is not enabled.');
			return false;
		}

		// Build Redis URL from environment variables
		const redisUrl = buildRedisUrl(process.env);

		if (!redisUrl) {
			console.warn(
				'Redis is enabled but neither REDIS_URL nor REDIS_HOST/REDIS_PORT are configured. Redis Health Client is not enabled.'
			);

			return false;
		}
		console.log('Starting Redis for Health Check...');

		// Never log the raw URL: it carries the Redis password in its userinfo section.
		console.log('REDIS_URL:', redactUrlCredentials(redisUrl));

		try {
			const { REDIS_HOST, REDIS_PORT } = process.env;

			// Parse Redis URL
			const parsedUrl = new URL(redisUrl);
			const isTls = parsedUrl.protocol === 'rediss:';
			const { username, password } = resolveRedisCredentials(parsedUrl, process.env);
			const host = parsedUrl.hostname || REDIS_HOST;
			const port = parseInt(parsedUrl.port || REDIS_PORT || '6379', 10);

			const redisConnectionOptions = {
				url: redisUrl,
				username,
				password,
				isolationPoolOptions: { min: 1, max: 10 }, // Limited connections for health checks
				socket: {
					tls: isTls, // enable TLS only when using rediss:// (kept in sync)
					host,
					port,
					passphrase: password,
					// TCP keepalive: node-redis 5+ takes the switch and the initial delay (ms) as two options
					keepAlive: true,
					keepAliveInitialDelay: 10_000,
					reconnectStrategy: (retries: number) => Math.min(1000 * Math.pow(2, retries), 5000),
					connectTimeout: 10_000,
					rejectUnauthorized: process.env.NODE_ENV === 'production'
				},
				// Keep the socket from idling out at LB/firewall
				pingInterval: 30_000, // send PING every 30s
				ttl: 60 * 60 // 1 hour
			};

			// Create Redis client
			// node-redis 6 types `socket` as a TCP-or-TLS union keyed on a literal `tls`; this object decides it at runtime.
			this._client = createClient(redisConnectionOptions as RedisClientOptions).on('error', (err) =>
				console.error('Redis Health Client Error', err)
			);

			await this._client.connect();
			console.log('Redis connected successfully.');
			return true;
		} catch (error) {
			console.error('Redis Health Connect Error:', redactUrlErrorInput(error));
			return false;
		}
	}

	// TODO: we probably have to call this somehow on app shutdown event
	private async stopRedis(): Promise<void> {
		if (this._client) {
			try {
				await this._client.disconnect();
			} catch (error) {
				console.error('Redis Health Disconnect Error: ', error);
			}
		}
	}

	// Note: this actually duplicate another health indicator we created in CustomHealthIndicator.
	// However in CustomHealthIndicator we use different method of testing Caching (can be Redis or Memory), but here
	// we explicitly test Redis. This is because we want to test Redis connection (if it's enabled) in this health check,
	// even if caching is not working for some reason.
	private async checkRedis(): Promise<boolean> {
		const randomKey = 'redis-health-check-' + uuid();

		let isRedisHealthy = false;

		if (this._client) {
			try {
				// The probe key expires on its own and is deleted right after the read. It used to be written with
				// no TTL and never removed, so every health check left one key behind for good: millions of them
				// on the shared Redis, which runs with `maxmemory-policy noeviction`.
				await this._client.set(randomKey, 'redis', { expiration: { type: 'EX', value: 60 } });
				const value = await this._client.get(randomKey);

				if (value === 'redis') isRedisHealthy = true;
			} catch (error) {
				console.error('Redis Health Error: ', error);
			} finally {
				// Not awaited: while Redis reconnects, node-redis queues the command, and awaiting it would hold the
				// health probe open for the whole outage. The TTL above removes the key if this delete never runs.
				void this._client.del(randomKey)?.catch?.(() => undefined);
			}
		}

		return isRedisHealthy;
	}
}
