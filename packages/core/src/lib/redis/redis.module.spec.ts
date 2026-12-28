import { Test } from '@nestjs/testing';
import { createClient } from 'redis';
import { captureBootLogs, REDIS_ENV_KEYS } from '../core/testing/boot-logging/boot-log.fixtures';
import { EVER_REDIS_CLIENT, RedisModule } from './redis.module';

jest.mock('redis', () => ({ createClient: jest.fn() }));

/** The client behind the rate limits, the login attempt counters and the other atomic operations. */
describe('RedisModule connection', () => {
	captureBootLogs(REDIS_ENV_KEYS);

	beforeEach(() => {
		(createClient as jest.Mock).mockReset().mockReturnValue({
			on: jest.fn().mockReturnThis(),
			connect: jest.fn().mockResolvedValue(undefined)
		});
		process.env.REDIS_ENABLED = 'true';
	});

	const resolveClient = async () => {
		const module = await Test.createTestingModule({ imports: [RedisModule] })
			.setLogger(false)
			.compile();
		return module.get(EVER_REDIS_CLIENT);
	};

	it('sends credentials with special characters as they are', async () => {
		process.env.REDIS_HOST = 'cache.internal';
		process.env.REDIS_PORT = '6379';
		process.env.REDIS_USER = 'app@team';
		process.env.REDIS_PASSWORD = 'p@ss:w/rd#1%';

		expect(await resolveClient()).not.toBeNull();

		expect(createClient).toHaveBeenCalledWith({
			url: 'redis://app%40team:p%40ss%3Aw%2Frd%231%25@cache.internal:6379'
		});
	});

	it('uses a stated REDIS_URL exactly as given', async () => {
		process.env.REDIS_URL = 'rediss://app:p%40ss@cache.internal:6380/2';
		process.env.REDIS_HOST = 'ignored.internal';
		process.env.REDIS_PORT = '6379';

		await resolveClient();

		expect(createClient).toHaveBeenCalledWith({ url: 'rediss://app:p%40ss@cache.internal:6380/2' });
	});

	it('provides no client without a URL and without both a host and a port', async () => {
		process.env.REDIS_HOST = 'cache.internal';

		expect(await resolveClient()).toBeNull();
		expect(createClient).not.toHaveBeenCalled();
	});
});
