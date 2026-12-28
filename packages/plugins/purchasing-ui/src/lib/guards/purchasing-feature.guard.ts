import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { PURCHASING_FALLBACK_LINK, PURCHASING_FEATURE } from '../purchasing-ui.constants';

/**
 * Whether the feature switches have been read. Right after signing in an organization is selected already, while the
 * lists of the switches are still empty; a tenant has a switch for every feature.
 */
export function areSwitchesRead(store: Store): boolean {
	return !!store.featureTenant?.length || !!store.featureOrganizations?.length;
}

/**
 * Keeps `/pages/purchasing` closed while `FEATURE_PURCHASING` is off, and sends the user to the dashboard.
 *
 * The feature switches are loaded by the page around this one and its header, which are rendered only after the first
 * page of a visit was let in. On a page opened directly by its address, or right after signing in, the answer is not
 * known yet: the page is let in, and `PurchasingShellComponent` shows nothing until it is and then makes the same
 * decision. Waiting here instead would wait forever.
 */
export const purchasingFeatureGuard: CanActivateFn = (): boolean | UrlTree => {
	const store = inject(Store);
	const router = inject(Router);
	if (store.hasFeatureEnabled(PURCHASING_FEATURE) || !store.selectedOrganization || !areSwitchesRead(store)) {
		return true;
	}
	return router.parseUrl(PURCHASING_FALLBACK_LINK);
};
