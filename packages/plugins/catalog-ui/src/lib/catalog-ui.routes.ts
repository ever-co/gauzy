import { Route, Routes } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import {
	CATALOG_COLLECTIONS_PATH,
	CATALOG_ITEMS_PATH,
	CATALOG_LINK,
	CATALOG_PRODUCTS_PATH,
	CATALOG_UNITS_PATH,
	INVENTORY_LINK
} from './catalog-ui.constants';
import { catalogFeatureGuard } from './guards/catalog-feature.guard';

/** The header keeps its organization selector: the catalog is one organization's. */
const SELECTORS = { project: false, team: false, employee: false, date: false, organization: true };

function gatedBy(permission: PermissionsEnum, redirectTo: string): Pick<Route, 'canActivate' | 'data'> {
	return {
		canActivate: [PermissionsGuard],
		data: { selectors: SELECTORS, permissions: { only: [permission], redirectTo } }
	};
}

/**
 * The pages of the catalog. There is no catch-all route: another plugin may register a page of its own under
 * `catalog/…`, and the router goes on to it when none of these paths match.
 */
export const CATALOG_ROUTES: Routes = [
	{ path: CATALOG_PRODUCTS_PATH, pathMatch: 'full', redirectTo: INVENTORY_LINK },
	{
		path: '',
		canActivate: [catalogFeatureGuard],
		loadComponent: () => import('./components/shell/catalog-shell.component').then((m) => m.CatalogShellComponent),
		children: [
			{ path: '', pathMatch: 'full', redirectTo: CATALOG_ITEMS_PATH },
			{
				path: CATALOG_ITEMS_PATH,
				...gatedBy(PermissionsEnum.PRODUCTS_VIEW, INVENTORY_LINK),
				loadComponent: () =>
					import('./components/items/catalog-items.component').then((m) => m.CatalogItemsComponent)
			},
			{
				path: `${CATALOG_ITEMS_PATH}/:productId`,
				...gatedBy(PermissionsEnum.PRODUCTS_VIEW, INVENTORY_LINK),
				loadComponent: () =>
					import('./components/items/catalog-item.component').then((m) => m.CatalogItemComponent)
			},
			{
				path: CATALOG_COLLECTIONS_PATH,
				...gatedBy(PermissionsEnum.COLLECTIONS_VIEW, CATALOG_LINK),
				loadComponent: () =>
					import('./components/collections/collections.component').then((m) => m.CollectionsComponent)
			},
			{
				path: CATALOG_UNITS_PATH,
				...gatedBy(PermissionsEnum.UNITS_VIEW, CATALOG_LINK),
				loadComponent: () => import('./components/units/units.component').then((m) => m.UnitsComponent)
			}
		]
	}
];
