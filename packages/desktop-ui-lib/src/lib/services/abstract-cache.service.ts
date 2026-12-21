import * as moment from 'moment';
import { Observable, tap } from 'rxjs';
import { ICache, StorageService } from './storage.service';
import { Store } from '../services';
import { hash } from 'hash-it';

export abstract class AbstractCacheService<T> {
	private readonly _DEFAULT_KEY = 'DEFAULT';
	private _duration: number; // Cache duration value in minutes;
	private _prefix: string;
	private _cache: {
		[id: string]: ICache<T>;
	} = {};
	/** Per key, the reads under way, by the order they were made in. */
	private _pending: {
		[id: string]: Map<number, ICache<T>>;
	} = {};
	/** Per key, the last entry whose read succeeded, and the order its read was made in. */
	private _succeeded: {
		[id: string]: { entry: ICache<T>; order: number };
	} = {};
	private _reads = 0;
	/** Counted up by `clear()`: a read made before it is kept neither in memory nor in storage. */
	private _generation = 0;

	constructor(
		protected _storageService: StorageService<T>,
		protected _store: Store
	) {
		this._duration = 500; // Default cache set to 500 milliseconds
		this._prefix = '';
	}

	public getValue(object?: any): Observable<T> {
		const key = object
			? this.prefix.concat(hash(object).toString())
			: this._DEFAULT_KEY;
		const item = this._cache[key]
			? this._cache[key]
			: this._storageService.getItem(key);

		if (!item) {
			return null;
		}
		if (this._store.isOffline) {
			/*
			^_^ Ignore expire date
			 */
		} else if (moment(new Date()).isAfter(item.expiresAt)) {
			return null;
		}
		return item.value;
	}

	/**
	 * Keeps a read. Lookups get the newest read that has not failed: one under way, or else the last that succeeded (in
	 * memory, or else in storage, which a failed read never reaches), so a lookup offline still finds the last value
	 * read. A read that succeeded stays, even when storage could not keep it (storage full). Storage keeps a read only
	 * when no later read was kept already, and a read made before `clear()` is kept nowhere.
	 */
	public setValue(value: Observable<T>, object?: any) {
		const key = object
			? this.prefix.concat(hash(object).toString())
			: this._DEFAULT_KEY;
		const expiresAt = moment(new Date())
			.add(this._duration, 'milliseconds')
			.toDate();
		const entry: ICache<T> = { expiresAt, value };
		const order = ++this._reads;
		const generation = this._generation;
		let read = false;
		const reading = value.pipe(tap(() => (read = true)));
		const pending = this._pending[key] ?? (this._pending[key] = new Map());
		pending.set(order, entry);
		this._cache[key] = entry;
		const isStored = () => generation === this._generation && (this._succeeded[key]?.order ?? 0) < order;
		this._storageService.setItem({ key, cache: { expiresAt, value: reading } }, isStored).then(
			() => this.settled(key, generation, order, entry),
			// Only storing it failed when the value was read: the read itself is good, and stays in memory. The caller
			// sees the failure from the read itself.
			() => this.settled(key, generation, order, read ? entry : null)
		);
	}

	/**
	 * A read is over: kept as the key's last successful read when it succeeded and none made after it did, and the key
	 * shows its newest read that has not failed. A read the cache was cleared after changes nothing.
	 */
	private settled(key: string, generation: number, order: number, succeeded: ICache<T> | null): void {
		if (generation !== this._generation) {
			return;
		}
		this._pending[key]?.delete(order);
		if (succeeded && (this._succeeded[key]?.order ?? 0) < order) {
			this._succeeded[key] = { entry: succeeded, order };
		}
		let newest = this._succeeded[key];
		for (const [pendingOrder, entry] of this._pending[key] ?? []) {
			if (!newest || pendingOrder > newest.order) {
				newest = { entry, order: pendingOrder };
			}
		}
		if (newest) {
			this._cache[key] = newest.entry;
		} else {
			delete this._cache[key];
		}
	}

	public clear() {
		this._generation++;
		this._cache = {};
		this._pending = {};
		this._succeeded = {};
		this._storageService.getAllKeys().forEach((key: string) => {
			if (key.includes(this.prefix)) {
				this._storageService.removeItem(key);
			}
		});
	}

	protected get duration(): number {
		return this._duration;
	}

	protected set duration(value: number) {
		this._duration = value;
	}

	protected get prefix(): string {
		return this._prefix;
	}

	protected set prefix(value: string) {
		this._prefix = hash(value).toString().concat('_');
	}
}
