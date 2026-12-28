jest.mock('../shared/validators/constraints', () => {
	const { ValidatorConstraint } = jest.requireActual('class-validator') as typeof import('class-validator');

	class PassingConstraint {
		validate(): boolean {
			return true;
		}
	}

	ValidatorConstraint({ name: 'PassingConstraint', async: false })(PassingConstraint);

	return new Proxy(
		{ __esModule: true },
		{
			get: (target, property) =>
				property in target ? target[property as keyof typeof target] : PassingConstraint
		}
	);
});

jest.mock('../role-permission/role-permission.module', () => {
	class RolePermissionModule {}

	return { RolePermissionModule };
});

jest.mock('../shared/guards', () => {
	class TenantPermissionGuard {}
	class PassingGuard {}

	return new Proxy(
		{ __esModule: true, TenantPermissionGuard },
		{
			get: (target, property) => (property in target ? target[property as keyof typeof target] : PassingGuard)
		}
	);
});

jest.mock('../tasks/task.module', () => {
	class TaskModule {}

	return { TaskModule };
});

// No test of this file talks to Redis: the clients are created by the factories under test only.
jest.mock('redis', () => ({ createClient: jest.fn() }));
jest.mock('@keyv/redis', () => ({ createKeyvNonBlocking: jest.fn() }));

// The module reads this switch once, while it is loaded: it decides which cache the API registers.
const redisEnabled = process.env.REDIS_ENABLED;
process.env.REDIS_ENABLED = 'true';

import { MODULE_METADATA } from '@nestjs/common/constants';
import { createKeyvNonBlocking } from '@keyv/redis';
import { CacheModule } from '@nestjs/cache-manager';
import { Keyv } from 'keyv';
import { captureBootLogs, REDIS_ENV_KEYS } from '../core/testing/boot-logging/boot-log.fixtures';
import { TaskMetadataBootstrapModule } from '../tasks/task-metadata-bootstrap';
import { AppModule } from './app.module';

afterAll(() => {
	if (redisEnabled === undefined) {
		delete process.env.REDIS_ENABLED;
	} else {
		process.env.REDIS_ENABLED = redisEnabled;
	}
});

describe('AppModule task metadata wiring', () => {
	it('registers the task metadata bootstrap module exactly once without constraining import order', () => {
		const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) as unknown[];

		expect(imports.filter((module) => module === TaskMetadataBootstrapModule)).toHaveLength(1);
	});
});

describe('AppModule cache connection', () => {
	const PASSWORD = 'p@ss:w/rd#1%';
	const ENCODED_PASSWORD = 'p%40ss%3Aw%2Frd%231%25';
	const logs = captureBootLogs(REDIS_ENV_KEYS);

	beforeEach(() => {
		(createKeyvNonBlocking as jest.Mock).mockReset().mockImplementation(() => new Keyv());
	});

	/** Runs the factory of the cache the API registers while Redis is on. */
	const createCacheOptions = () => {
		const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) as any[];
		const cacheModule = imports.find((entry) => entry?.module === CacheModule);
		const options = cacheModule.providers.find((provider: any) => typeof provider.useFactory === 'function');
		return options.useFactory();
	};

	it('sends credentials with special characters as they are, and never logs the password', async () => {
		process.env.REDIS_HOST = 'cache.internal';
		process.env.REDIS_PORT = '6379';
		process.env.REDIS_USER = 'app@team';
		process.env.REDIS_PASSWORD = PASSWORD;

		expect((await createCacheOptions()).stores).toBeDefined();

		// The client decodes the credentials of the URL, and takes the separate options as they are.
		expect(createKeyvNonBlocking).toHaveBeenCalledWith(
			expect.objectContaining({
				url: `redis://app%40team:${ENCODED_PASSWORD}@cache.internal:6379`,
				username: 'app@team',
				password: PASSWORD,
				socket: expect.objectContaining({ host: 'cache.internal', port: 6379 })
			})
		);
		expect(logs.lines.join('\n')).not.toContain(PASSWORD);
		expect(logs.lines.join('\n')).not.toContain(ENCODED_PASSWORD);
	});

	it('sends a password without a user name for the default user', async () => {
		process.env.REDIS_HOST = 'cache.internal';
		process.env.REDIS_PORT = '6379';
		process.env.REDIS_USER = '';
		process.env.REDIS_PASSWORD = PASSWORD;

		await createCacheOptions();

		expect(createKeyvNonBlocking).toHaveBeenCalledWith(
			expect.objectContaining({
				url: `redis://:${ENCODED_PASSWORD}@cache.internal:6379`,
				username: undefined,
				password: PASSWORD
			})
		);
	});

	it('decodes the credentials of REDIS_URL and passes the URL on as given', async () => {
		const url = `rediss://app:${ENCODED_PASSWORD}@cache.internal:6380`;
		process.env.REDIS_URL = url;

		await createCacheOptions();

		expect(createKeyvNonBlocking).toHaveBeenCalledWith(
			expect.objectContaining({
				url,
				username: 'app',
				password: PASSWORD,
				socket: expect.objectContaining({ host: 'cache.internal', port: 6380, tls: true })
			})
		);
	});

	it('keeps the cache in memory when neither a URL nor a host and a port are configured', async () => {
		expect(await createCacheOptions()).toEqual({});
		expect(createKeyvNonBlocking).not.toHaveBeenCalled();
	});
});
