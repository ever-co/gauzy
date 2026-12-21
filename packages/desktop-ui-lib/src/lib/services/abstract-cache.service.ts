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
	/** Per key, the last entry whose read succeeded, and in which order its read was made. */
	private _succeeded: {
		[id: string]: { entry: ICache<T>; order: number };
	} = {};
	private _reads = 0;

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
	 * Keeps a read: lookups get it at once, while it is under way too. A read that fails gives back the last read that
	 * succeeded (in memory, or else in storage, which a failed read never reaches), so a lookup offline still finds the
	 * last value read. A read that succeeded stays, even when storage could not keep it (storage full).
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
		let read = false;
		const reading = value.pipe(tap(() => (read = true)));
		this._cache[key] = entry;
		this._storageService.setItem({ key, cache: { expiresAt, value: reading } }).then(
			() => this.succeeded(key, entry, order),
			() => {
				if (read) {
					// Only storing it failed: the read itself is good, and stays in memory
					this.succeeded(key, entry, order);
					return;
				}
				// Unless a later read replaced it meanwhile. The caller sees the failure from the read itself.
				if (this._cache[key] !== entry) {
					return;
				}
				const last = this._succeeded[key];
				if (last) {
					this._cache[key] = last.entry;
				} else {
					delete this._cache[key];
				}
			}
		);
	}

	/** Keeps the entry as the key's last successful read, unless a read made after it succeeded already. */
	private succeeded(key: string, entry: ICache<T>, order: number): void {
		if (!this._succeeded[key] || this._succeeded[key].order < order) {
			this._succeeded[key] = { entry, order };
		}
	}

	public clear() {
		this._cache = {};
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
