import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Store, UsersService } from '@gauzy/ui-core/core';
import { ADMIN_CONSOLE_FEATURE } from '../admin-console-ui.constants';

/** What the app reads the signed-in user with as it starts: asked for alike, the answer is shared and not read twice. */
const USER_RELATIONS = ['role', 'tenant', 'tenant.featureOrganizations', 'tenant.featureOrganizations.feature'];

/**
 * The features of the tenant, which the app loads as it starts or with its first page: a link to the console that was
 * opened signed out is followed right after signing in, before either.
 */
async function loadTenantFeatures(store: Store, usersService: UsersService): Promise<void> {
	try {
		const { tenant } = await usersService.getMe(USER_RELATIONS, true);
		store.featureTenant = (tenant?.featureOrganizations ?? []).filter((row) => !row.organizationId);
	} catch {
		// Nothing is known of the features then, which reads as off.
	}
}

/**
 * Opens the console only where its feature is on: for the organization the person works in when that has a setting of
 * its own, else for the tenant, as the API decides it. A link kept from before leads to the settings.
 */
export const adminConsoleFeatureGuard: CanActivateFn = async (): Promise<boolean | UrlTree> => {
	const store = inject(Store);
	const router = inject(Router);
	const usersService = inject(UsersService);
	if (!store.featureTenant?.length) await loadTenantFeatures(store, usersService);
	return store.hasFeatureEnabled(ADMIN_CONSOLE_FEATURE) || router.parseUrl('/pages/settings');
};
