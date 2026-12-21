import { of } from 'rxjs';
import { AbstractCacheService } from './abstract-cache.service';
import { ProjectCacheService } from './project-cache.service';
import { StorageService } from './storage.service';
import { Store } from './store.service';
import { TaskCacheService } from './task-cache.service';
import { UserOrganizationCacheService } from './user-organization-cache.service';

describe('Desktop timer caches', () => {
	const SECOND = 1000;
	const store = { isOffline: false };
	// Nothing kept between instances: each cache answers from what it was given here
	const storage = {
		getItem: () => null,
		setItem: () => Promise.resolve(),
		getAllKeys: () => [],
		removeItem: () => undefined
	} as unknown as StorageService<never>;

	beforeEach(() => {
		jest.useFakeTimers();
		jest.setSystemTime(new Date('2026-12-21T10:00:00Z'));
		store.isOffline = false;
	});

	afterEach(() => jest.useRealTimers());

	it.each([
		['the task list', '30 seconds', () => new TaskCacheService(storage, store as Store), 30 * SECOND],
		['the project list', '30 seconds', () => new ProjectCacheService(storage, store as Store), 30 * SECOND],
		[
			"the user, with the organization's tracking settings,",
			'5 minutes',
			() => new UserOrganizationCacheService(storage, store as Store),
			5 * 60 * SECOND
		]
	])('reads %s again from the server after %s', (_, __, create: () => AbstractCacheService<unknown>, duration) => {
		const cache = create();
		const read = of('read');
		cache.setValue(read, 'request');

		jest.setSystemTime(Date.now() + duration);
		expect(cache.getValue('request')).toBe(read);

		jest.setSystemTime(Date.now() + 1);
		expect(cache.getValue('request')).toBeNull();
	});

	it('keeps the last read offline, however old it is', () => {
		const cache = new UserOrganizationCacheService(storage, store as Store);
		const read = of('read');
		cache.setValue(read, 'me');

		store.isOffline = true;
		jest.setSystemTime(Date.now() + 24 * 3600 * SECOND);
		expect(cache.getValue('me')).toBe(read);
	});
});
