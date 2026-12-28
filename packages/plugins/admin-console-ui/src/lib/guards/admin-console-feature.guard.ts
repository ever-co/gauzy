import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { ADMIN_CONSOLE_FEATURE } from '../admin-console-ui.constants';

/** Opens the console only where its feature is on for the tenant; a link kept from before leads to the settings. */
export const adminConsoleFeatureGuard: CanActivateFn = (): boolean | UrlTree => {
	const store = inject(Store);
	const router = inject(Router);
	return store.hasFeatureEnabled(ADMIN_CONSOLE_FEATURE) ? true : router.parseUrl('/pages/settings');
};
