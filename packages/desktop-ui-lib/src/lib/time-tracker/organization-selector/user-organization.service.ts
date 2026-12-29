import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable } from '@angular/core';
import {
	IFeatureOrganization,
	IPagination,
	IUser,
	IUserOrganization,
	IUserOrganizationFindInput,
	IUserUpdateInput
} from '@gauzy/contracts';
import { toParams } from '@gauzy/ui-core/common';
import { catchError, firstValueFrom, forkJoin, map, Observable, of, shareReplay } from 'rxjs';
import { SKIP_ERROR_NOTIFICATION } from '../../interceptors/skip-error-notification.token';
import { OrganizationsCacheService } from '../../services/organizations-cache.service';
import { UserOrganizationCacheService } from '../../services/user-organization-cache.service';
import { API_PREFIX } from '../../constants/app.constants';

@Injectable({
	providedIn: 'root'
})
export class UserOrganizationService {
	constructor(
		private readonly _userOrganizationsCacheService: OrganizationsCacheService,
		private readonly _userOrganizationCacheService: UserOrganizationCacheService,
		private readonly _http: HttpClient
	) {}

	/**
	 * Fetches all user organizations with optional relations, where conditions, and inclusion of employee information.
	 *
	 * @param relations Optional array of relation names to include.
	 * @param where Optional filtering conditions.
	 * @param includeEmployee Whether to include employee information.
	 * @returns A promise resolving to an object with `items` and `total` representing user organizations and total count.
	 */
	public async getAll(
		relations: string[] = [],
		where?: IUserOrganizationFindInput,
		includeEmployee: boolean = false
	): Promise<IPagination<IUserOrganization>> {
		// Construct request parameters
		const params = { relations, where, includeEmployee };

		// Get cached observable for user organizations
		let usersOrganizations$ = this._userOrganizationsCacheService.getValue('all');

		if (!usersOrganizations$) {
			// If no cached observable, fetch from the server
			usersOrganizations$ = this._http
				.get<IPagination<IUserOrganization>>(`${API_PREFIX}/user-organization`, {
					params: toParams(params)
				})
				.pipe(
					map((response: any) => response), // Map to ensure correct data handling
					shareReplay(1) // Cache the result for future use
				);

			// Store the observable in the cache
			this._userOrganizationsCacheService.setValue(usersOrganizations$, 'all');
		}

		// Convert observable to promise and return
		return await firstValueFrom(usersOrganizations$);
	}

	/**
	 * Retrieves detailed information about the current user's details, with the features that apply to them
	 * (`tenant.featureOrganizations`, for `Store.setFeaturesOf`): the tenant's own and those of the employee's
	 * organization. The field is left out when they could not be read.
	 *
	 * @param options.fresh Reads the server past the cache (and caches what it read), for a timer start that must
	 * apply the organization's tracking settings as they are now.
	 * @returns {Promise<IUser>} The user me details.
	 */
	public async detail(options?: { fresh?: boolean }): Promise<IUser> {
		// Check if the user organization details are already cached
		let user$ = options?.fresh ? null : this._userOrganizationCacheService.getValue('me');

		// If not cached, fetch the details from the server
		if (!user$) {
			const params = toParams({
				relations: ['tenant', 'role', 'role.rolePermissions'],
				includeEmployee: true,
				includeOrganization: true
			});

			user$ = forkJoin([this._http.get<IUser>(`${API_PREFIX}/user/me`, { params }), this.readFeatures()]).pipe(
				// `any`: the cache is typed for user organizations
				map(([user, features]): any => this.withFeatures(user, features)),
				shareReplay(1)
			);

			// Cache the fetched user organization details
			this._userOrganizationCacheService.setValue(user$, 'me');
		}

		// Return the first value from the observable
		return firstValueFrom(user$);
	}

	/**
	 * Reads the features of the signed-in user's tenant, on a request of their own: in one request with the role's
	 * permissions the server would join every feature with every permission, tens of thousands of rows for each read.
	 * A read that fails gives `null` and shows no error: the user is still read, and the features known before stay.
	 */
	private readFeatures(): Observable<IFeatureOrganization[] | null> {
		const params = toParams({
			relations: ['tenant', 'tenant.featureOrganizations', 'tenant.featureOrganizations.feature']
		});
		const context = new HttpContext().set(SKIP_ERROR_NOTIFICATION, true);

		return this._http.get<IUser>(`${API_PREFIX}/user/me`, { params, context }).pipe(
			map((user) => user?.tenant?.featureOrganizations ?? null),
			catchError(() => of(null))
		);
	}

	/** The user with the features that apply to them, without those of the tenant's other organizations (it is cached). */
	private withFeatures(user: IUser, features: IFeatureOrganization[] | null): IUser {
		if (!features || !user?.tenant) {
			return user;
		}
		const organizationId = user.employee?.organizationId ?? user.employee?.organization?.id;
		const featureOrganizations = features.filter(
			(feature) => !feature.organizationId || feature.organizationId === organizationId
		);
		return { ...user, tenant: { ...user.tenant, featureOrganizations } };
	}

	/**
	 * Updates the preferred language for a user.
	 *
	 * @param input - The `IUserUpdateInput` object containing the updated user language preference.
	 * @returns A `Promise<void>` indicating the completion of the update operation.
	 */
	public async updatePreferredLanguage(input: IUserUpdateInput): Promise<void> {
		// Sends an HTTP PUT request to update the user's preferred language.
		await firstValueFrom(this._http.put(`${API_PREFIX}/user/preferred-language`, input));
	}
}
