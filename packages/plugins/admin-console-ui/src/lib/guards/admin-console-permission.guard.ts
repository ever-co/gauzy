import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsService, Store } from '@gauzy/ui-core/core';

/** What a route of the console names under `data.permissions`, in the shape the app's own routes use. */
export interface IAdminConsoleRoutePermissions {
	/** Any of them opens the route. */
	only: PermissionsEnum[];
	/** Where a person without any of them is sent. */
	redirectTo: string;
}

/**
 * Opens a route of the console to a person who holds any of the permissions it names.
 *
 * Not the app's `PermissionsGuard`: that one asks `GET /auth/permissions`, which knows the permissions of
 * `PermissionsEnum` only and answers 400 to one a plugin contributes, so it would turn everybody away. This one reads
 * the permissions of the person's role the app has loaded, as the menu does. The API still asks for the same
 * permission on each of its routes.
 */
export const adminConsolePermissionGuard: CanActivateFn = async (route): Promise<boolean | UrlTree> => {
	const store = inject(Store);
	const router = inject(Router);
	const permissionsService = inject(PermissionsService);
	const { only, redirectTo } = route.data['permissions'] as IAdminConsoleRoutePermissions;

	// A page opened by its address, or right after signing in, is asked for before the app has the permissions.
	if (!store.userRolePermissions?.length) await permissionsService.loadPermissions();
	return store.hasAnyPermission(...only) || router.parseUrl(redirectTo);
};
