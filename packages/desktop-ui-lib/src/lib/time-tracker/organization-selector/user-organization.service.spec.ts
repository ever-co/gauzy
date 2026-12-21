import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { IUser } from '@gauzy/contracts';
import { OrganizationsCacheService } from '../../services/organizations-cache.service';
import { StorageService } from '../../services/storage.service';
import { Store } from '../../services/store.service';
import { UserOrganizationCacheService } from '../../services/user-organization-cache.service';
import { UserOrganizationService } from './user-organization.service';

describe('UserOrganizationService', () => {
	let service: UserOrganizationService;
	let http: HttpTestingController;

	beforeEach(() => {
		const storage = {
			getItem: () => null,
			setItem: () => Promise.resolve(),
			getAllKeys: () => [],
			removeItem: () => undefined
		} as unknown as StorageService<never>;
		TestBed.configureTestingModule({
			providers: [
				{ provide: OrganizationsCacheService, useValue: {} },
				{
					provide: UserOrganizationCacheService,
					useValue: new UserOrganizationCacheService(storage, { isOffline: false } as Store)
				}
			]
		});
		service = TestBed.inject(UserOrganizationService);
		http = TestBed.inject(HttpTestingController);
	});

	afterEach(() => http.verify());

	const answer = (user: Partial<IUser>) => http.expectOne((request) => request.url.endsWith('/user/me')).flush(user);

	it('answers from the cache, and reads the server past it when asked for a fresh read', async () => {
		const first = service.detail();
		answer({ id: 'user-1', firstName: 'Before' });
		await expect(first).resolves.toMatchObject({ firstName: 'Before' });

		// Cached: no request
		await expect(service.detail()).resolves.toMatchObject({ firstName: 'Before' });

		const fresh = service.detail({ fresh: true });
		answer({ id: 'user-1', firstName: 'After' });
		await expect(fresh).resolves.toMatchObject({ firstName: 'After' });

		// What the fresh read found is cached in turn
		await expect(service.detail()).resolves.toMatchObject({ firstName: 'After' });
	});
});
