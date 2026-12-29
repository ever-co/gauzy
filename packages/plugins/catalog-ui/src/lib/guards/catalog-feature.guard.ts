import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { CATALOG_FEATURE, INVENTORY_LINK, ITEM_MASTER_FEATURE } from '../catalog-ui.constants';

/** Whether the tenant has the catalog's pages: the catalog's routes and the item master, both on. */
export function hasCatalogPages(store: Pick<Store, 'hasFeatureEnabled'>): boolean {
	return store.hasFeatureEnabled(CATALOG_FEATURE) && store.hasFeatureEnabled(ITEM_MASTER_FEATURE);
}

/** Opens the catalog's pages only where both features are on; elsewhere a link to them leads to the inventory. */
export const catalogFeatureGuard: CanActivateFn = () =>
	hasCatalogPages(inject(Store)) || inject(Router).parseUrl(INVENTORY_LINK);
