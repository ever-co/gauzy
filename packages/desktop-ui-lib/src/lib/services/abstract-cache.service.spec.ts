import { firstValueFrom, Observable, of, Subject, throwError } from 'rxjs';
import { AbstractCacheService } from './abstract-cache.service';
import { StorageService } from './storage.service';
import { Store } from './store.service';

class ReadCache extends AbstractCacheService<string> {
	constructor(storage: StorageService<string>, store: Store) {
		super(storage, store);
		this.duration = 60 * 1000;
		this.prefix = 'reads';
	}
}

describe('AbstractCacheService', () => {
	const store = { isOffline: false };
	let cache: ReadCache;

	beforeEach(() => {
		localStorage.clear();
		store.isOffline = false;
		cache = new ReadCache(new StorageService<string>(), store as Store);
	});

	// The storage write waits for the read before it keeps it
	const settled = () => new Promise((resolve) => setTimeout(resolve));
	const valueOf = (value: Observable<string> | null) => (value ? firstValueFrom(value) : null);

	it('gives a read to lookups while it is under way, and keeps it once read', async () => {
		const read = of('tasks');
		cache.setValue(read, 'request');

		expect(cache.getValue('request')).toBe(read);
		await settled();
		await expect(valueOf(cache.getValue('request'))).resolves.toBe('tasks');
	});

	it('gives back the value it held when a read that replaced it fails, so a lookup offline still finds it', async () => {
		cache.setValue(of('tasks read before'), 'request');
		await settled();

		const failed = throwError(() => new Error('offline'));
		cache.setValue(failed, 'request');
		await settled();
		store.isOffline = true;

		await expect(valueOf(cache.getValue('request'))).resolves.toBe('tasks read before');
	});

	it('gives back the stored value when a read made after a restart fails', async () => {
		cache.setValue(of('tasks read before'), 'request');
		await settled();
		const restarted = new ReadCache(new StorageService<string>(), store as Store);

		restarted.setValue(
			throwError(() => new Error('offline')),
			'request'
		);
		await settled();

		await expect(valueOf(restarted.getValue('request'))).resolves.toBe('tasks read before');
	});

	it('keeps nothing from a first read that fails, and leaves no rejection unhandled', async () => {
		const unhandled = jest.fn();
		process.on('unhandledRejection', unhandled);
		try {
			cache.setValue(
				throwError(() => new Error('offline')),
				'request'
			);
			await settled();
			await settled();

			expect(cache.getValue('request')).toBeNull();
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off('unhandledRejection', unhandled);
		}
	});

	it('keeps a read that succeeded though storage could not keep it', async () => {
		cache.setValue(of('tasks read before'), 'request');
		await settled();
		const full = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('QuotaExceededError');
		});
		try {
			cache.setValue(of('tasks read now'), 'request');
			await settled();
			store.isOffline = true;

			await expect(valueOf(cache.getValue('request'))).resolves.toBe('tasks read now');
		} finally {
			full.mockRestore();
		}
	});

	it('gives back the last successful read when two overlapping reads fail, not the first one', async () => {
		cache.setValue(of('user read before'), 'request');
		await settled();
		const first = new Subject<string>();
		const second = new Subject<string>();
		cache.setValue(first, 'request');
		cache.setValue(second, 'request');

		first.error(new Error('offline'));
		second.error(new Error('offline'));
		await settled();
		store.isOffline = true;

		await expect(valueOf(cache.getValue('request'))).resolves.toBe('user read before');
	});

	it('keeps a later read when an earlier one fails after it', async () => {
		let fail: (error: Error) => void;
		const slow = new Observable<string>((subscriber) => {
			fail = (error) => subscriber.error(error);
		});
		cache.setValue(slow, 'request');
		const later = of('tasks read later');
		cache.setValue(later, 'request');

		fail(new Error('timeout'));
		await settled();

		expect(cache.getValue('request')).toBe(later);
	});

	it('shows a read that succeeds after a later one failed, not the older value it held', async () => {
		cache.setValue(of('user read before'), 'request');
		await settled();
		const first = new Subject<string>();
		const second = new Subject<string>();
		cache.setValue(first, 'request');
		cache.setValue(second, 'request');

		second.error(new Error('offline'));
		await settled();
		first.next('user read now');
		first.complete();
		await settled();
		store.isOffline = true;

		expect(cache.getValue('request')).toBe(first);
	});

	it('keeps nothing of a read made before the cache was cleared, in memory or in storage', async () => {
		const before = new Subject<string>();
		cache.setValue(before, 'request');
		cache.clear();
		const after = new Subject<string>();
		cache.setValue(after, 'request');

		before.next('organization read before');
		before.complete();
		await settled();
		after.error(new Error('offline'));
		await settled();
		store.isOffline = true;

		expect(cache.getValue('request')).toBeNull();
		const restarted = new ReadCache(new StorageService<string>(), store as Store);
		expect(restarted.getValue('request')).toBeNull();
	});

	it('keeps the later read in storage when an earlier one is read after it', async () => {
		const earlier = new Subject<string>();
		cache.setValue(earlier, 'request');
		cache.setValue(of('tasks read later'), 'request');
		await settled();

		earlier.next('tasks read earlier');
		earlier.complete();
		await settled();
		store.isOffline = true;
		const restarted = new ReadCache(new StorageService<string>(), store as Store);

		await expect(valueOf(restarted.getValue('request'))).resolves.toBe('tasks read later');
	});
});
