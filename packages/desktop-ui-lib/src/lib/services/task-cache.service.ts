import { Injectable } from '@angular/core';
import { AbstractCacheService } from './abstract-cache.service';
import { IPagination, ITask } from '@gauzy/contracts';
import { StorageService } from './storage.service';
import { Store } from '../services';

@Injectable({
	providedIn: 'root',
})
export class TaskCacheService extends AbstractCacheService<ITask[] | IPagination<ITask>> {
	constructor(
		protected _storageService: StorageService<ITask[] | IPagination<ITask>>,
		protected _store: Store
	) {
		super(_storageService, _store);
		this.prefix = TaskCacheService.name.toString();
		// A task created or changed in the web shows within 30 seconds; offline, the last read stays
		this.duration = 30 * 1000;
	}
}
