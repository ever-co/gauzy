import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { IFeatureOrganization, IUser } from '@gauzy/contracts';
import { SKIP_ERROR_NOTIFICATION } from '../../interceptors/skip-error-notification.token';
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

	const features = () =>
		http.expectOne(({ url, urlWithParams }) => url.endsWith('/user/me') && urlWithParams.includes('featureOrg'));
	const details = () =>
		http.expectOne(({ url, urlWithParams }) => url.endsWith('/user/me') && !urlWithParams.includes('featureOrg'));
	const answer = (user: Partial<IUser>, featureOrganizations: Partial<IFeatureOrganization>[] = []) => {
		details().flush(user);
		features().flush({ id: user.id, tenant: { id: 'tenant-1', featureOrganizations } });
	};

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

	describe('the features of the user', () => {
		const user = {
			id: 'user-1',
			tenant: { id: 'tenant-1', name: 'Tenant' },
			employee: { id: 'employee-1', organizationId: 'organization-1' }
		} as IUser;
		const tenantRow = { featureId: 'feature-1', isEnabled: true };
		const ownRow = { featureId: 'feature-1', isEnabled: false, organizationId: 'organization-1' };
		const otherRow = { featureId: 'feature-1', isEnabled: true, organizationId: 'organization-2' };

		it("come with the user: the tenant's own and those of the employee's organization", async () => {
			const read = service.detail();
			answer(user, [tenantRow, ownRow, otherRow]);

			await expect(read).resolves.toEqual({
				...user,
				tenant: { ...user.tenant, featureOrganizations: [tenantRow, ownRow] }
			});
			// Cached with the user: no request
			await expect(service.detail()).resolves.toHaveProperty('tenant.featureOrganizations');
		});

		it("are read apart from the role's permissions, which the server would join with every feature", () => {
			service.detail();

			expect(details().request.urlWithParams).toContain('role.rolePermissions');
			const request = features().request;
			expect(request.urlWithParams).toContain('tenant.featureOrganizations.feature');
			expect(request.urlWithParams).not.toContain('role');
		});

		it('are left out when they cannot be read: the user is still read, and no error is shown', async () => {
			const read = service.detail();
			details().flush(user);
			const request = features();
			expect(request.request.context.get(SKIP_ERROR_NOTIFICATION)).toBe(true);
			request.flush('Bad gateway', { status: 502, statusText: 'Bad gateway' });

			await expect(read).resolves.toEqual(user);
		});

		it('do not hide that the user could not be read', async () => {
			const read = service.detail();
			features();
			details().flush('Bad gateway', { status: 502, statusText: 'Bad gateway' });

			await expect(read).rejects.toMatchObject({ status: 502 });
		});
	});
});
