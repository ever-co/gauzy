import { Injector } from '@angular/core';
import { PermissionsEnum } from '@gauzy/contracts';
import { defineDeclarativePlugin, PluginNavItemInput, PluginRouteInput, PluginUiDefinition } from '@gauzy/plugin-ui';
import { NavMenuBuilderService, Store } from '@gauzy/ui-core/core';
import {
	CATALOG_FEATURE,
	CATALOG_LINK,
	CATALOG_NAV_BEFORE_ID,
	CATALOG_NAV_ID,
	CATALOG_NAV_SECTION_ID,
	CATALOG_PATH,
	ITEM_MASTER_FEATURE
} from './catalog-ui.constants';
import en from '../i18n/en.json';

/**
 * `/pages/catalog`, loaded on the first visit. The guards are on the pages inside and not here, because the link
 * `/pages/catalog/products` of the feature list leads to the inventory page whether or not the pages are on.
 */
export const CATALOG_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: CATALOG_PATH,
	loadChildren: () => import('./catalog-ui.routes').then((m) => m.CATALOG_ROUTES)
};

/** Inventory, Catalog: the entry right after Inventory. A menu entry names one feature; `hide` adds the other. */
export const CATALOG_NAV_ITEM: PluginNavItemInput & { pathMatch: 'prefix' } = {
	id: CATALOG_NAV_ID,
	title: 'Catalog',
	icon: 'fas fa-tags',
	link: CATALOG_LINK,
	pathMatch: 'prefix',
	data: {
		translationKey: 'CATALOG.MENU',
		permissionKeys: [PermissionsEnum.PRODUCTS_VIEW],
		featureKey: ITEM_MASTER_FEATURE
	}
};

/** Adds the menu entry, which the menu shows only while both features are on for the tenant. */
export function registerCatalogNavItem(injector: Injector): void {
	const store = injector.get(Store);
	const hide = () => !store.hasFeatureEnabled(CATALOG_FEATURE);
	injector
		.get(NavMenuBuilderService)
		.addNavMenuItems(
			[{ ...CATALOG_NAV_ITEM, data: { ...CATALOG_NAV_ITEM.data, hide } }] as never,
			CATALOG_NAV_SECTION_ID,
			CATALOG_NAV_BEFORE_ID
		);
}

const declarative = defineDeclarativePlugin('catalog', {
	version: '0.1.0',
	location: 'page-sections',
	routes: [CATALOG_ROUTE],
	permissionKeys: [PermissionsEnum.PRODUCTS_VIEW],
	translationNamespace: 'CATALOG',
	translations: { en }
});

/**
 * Item catalog UI plugin (`@gauzy/plugin-catalog-ui`): `/pages/catalog` with the items (where each is sold, its
 * related items, the images and tags of its variants), the collections and the units of measure. Shown only where
 * `FEATURE_CATALOG` and `FEATURE_ITEM_MASTER` (off by default) are both on for the tenant.
 */
export const CatalogUiPlugin: PluginUiDefinition = {
	...declarative,
	bootstrap: (injector: Injector) => {
		declarative.bootstrap?.(injector);
		registerCatalogNavItem(injector);
	}
};
