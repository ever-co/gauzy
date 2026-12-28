import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Store, UsersService } from '@gauzy/ui-core/core';
import { ADMIN_CONSOLE_FEATURE } from '../admin-console-ui.constants';

/** What the app reads the signed-in user with as it starts: asked for alike, the answer is shared and not read twice. */
const USER_RELATIONS = ['role', 'tenant', 'tenant.featureOrganizations', 'tenant.featureOrganizations.feature'];

/**
 * Whether the app has the features yet. It loads those of the tenant as it starts or with its first page, and those of
 * the organization with the header around the page: a reload, and a link followed right after signing in, come before.
 */
function hasFeatures(store: Store): boolean {
	return !!store.featureTenant?.length && !!store.selectedOrganization?.featureOrganizations;
}

/** The features of the tenant, and of the organization the API answers the person for. */
async function loadFeatures(store: Store, usersService: UsersService): Promise<void> {
	try {
		const { tenant, lastOrganizationId } = await usersService.getMe(USER_RELATIONS, true);
		const rows = tenant?.featureOrganizations ?? [];
		store.featureTenant = rows.filter((row) => !row.organizationId);
		store.featureOrganizations = rows.filter(
			(row) => row.organizationId && row.organizationId === lastOrganizationId
		);
	} catch {
		// What the app has already decides then, and nothing at all reads as off.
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
	if (!hasFeatures(store)) await loadFeatures(store, usersService);
	return store.hasFeatureEnabled(ADMIN_CONSOLE_FEATURE) || router.parseUrl('/pages/settings');
};
