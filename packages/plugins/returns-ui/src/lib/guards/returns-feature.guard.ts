import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { RETURNS_FEATURE } from '../returns-ui.constants';

/** Opens the returns desk only where its feature is on for the tenant; a link kept from before leads to the home. */
export const returnsFeatureGuard: CanActivateFn = (): boolean | UrlTree => {
	const store = inject(Store);
	const router = inject(Router);
	return store.hasFeatureEnabled(RETURNS_FEATURE) ? true : router.parseUrl('/pages/dashboard');
};
