import { Injectable } from '@angular/core';
import { AbstractCacheService } from './abstract-cache.service';
import { IUserOrganization } from '@gauzy/contracts';
import { StorageService } from './storage.service';
import { Store } from '../services';

@Injectable({
	providedIn: 'root',
})
export class UserOrganizationCacheService extends AbstractCacheService<IUserOrganization> {
	constructor(
		protected _storageService: StorageService<IUserOrganization>,
		protected _store: Store
	) {
		super(_storageService, _store);
		this.prefix = UserOrganizationCacheService.name.toString();
		// The user, with the organization's tracking settings: a change made in the web is read within 5 minutes;
		// offline, the last read stays
		this.duration = 5 * 60 * 1000;
	}
}
