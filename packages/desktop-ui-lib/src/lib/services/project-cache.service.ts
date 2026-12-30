import { Injectable } from '@angular/core';
import { IOrganizationProject, IPagination } from '@gauzy/contracts';
import { Store } from '../services';
import { AbstractCacheService } from './abstract-cache.service';
import { StorageService } from './storage.service';

@Injectable({
	providedIn: 'root'
})
export class ProjectCacheService extends AbstractCacheService<
	IOrganizationProject[] | IPagination<IOrganizationProject>
> {
	constructor(
		protected _storageService: StorageService<IOrganizationProject[] | IPagination<IOrganizationProject>>,
		protected _store: Store
	) {
		super(_storageService, _store);
		this.prefix = ProjectCacheService.name.toString();
		// A project created or changed in the web shows within 30 seconds; offline, the last read stays
		this.duration = 30 * 1000;
	}
}
