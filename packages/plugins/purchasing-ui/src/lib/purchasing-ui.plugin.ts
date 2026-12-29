import { PermissionsEnum } from '@gauzy/contracts';
import { defineDeclarativePlugin, PluginNavItemInput, PluginRouteInput, PluginUiDefinition } from '@gauzy/plugin-ui';
import {
	GOODS_RECEIPTS_LINK,
	PURCHASE_ORDERS_LINK,
	PURCHASING_FEATURE,
	PURCHASING_LINK,
	PURCHASING_PATH,
	PURCHASING_VIEW_PERMISSIONS,
	VENDOR_TERMS_LINK
} from './purchasing-ui.constants';
import { purchasingFeatureGuard } from './guards/purchasing-feature.guard';

/** `/pages/purchasing`, loaded on first visit and closed while `FEATURE_PURCHASING` is off. */
export const PURCHASING_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: PURCHASING_PATH,
	loadChildren: () => import('./purchasing.routes').then((m) => m.PURCHASING_ROUTES),
	canActivate: [purchasingFeatureGuard],
	data: {
		selectors: { project: false, team: false, employee: false, date: false, organization: true }
	}
};

/**
 * The menu group. The menu itself leaves out an entry whose feature is off for the selected organization or whose
 * permission the user does not hold, so with `FEATURE_PURCHASING` off it looks as it did before.
 */
export const PURCHASING_NAV_GROUP: PluginNavItemInput = {
	id: 'purchasing',
	title: 'Purchasing',
	icon: 'fas fa-truck',
	link: PURCHASING_LINK,
	data: {
		translationKey: 'PURCHASING.MENU.GROUP',
		featureKey: PURCHASING_FEATURE,
		permissionKeys: PURCHASING_VIEW_PERMISSIONS
	},
	items: [
		{
			id: 'purchasing-orders',
			title: 'Purchase orders',
			icon: 'fas fa-file-alt',
			link: PURCHASE_ORDERS_LINK,
			data: {
				translationKey: 'PURCHASING.MENU.ORDERS',
				featureKey: PURCHASING_FEATURE,
				permissionKeys: [PermissionsEnum.PURCHASE_ORDERS_VIEW]
			}
		},
		{
			id: 'purchasing-receipts',
			title: 'Goods receipts',
			icon: 'fas fa-dolly',
			link: GOODS_RECEIPTS_LINK,
			data: {
				translationKey: 'PURCHASING.MENU.RECEIPTS',
				featureKey: PURCHASING_FEATURE,
				permissionKeys: [PermissionsEnum.GOODS_RECEIPTS_VIEW]
			}
		},
		{
			id: 'purchasing-vendor-terms',
			title: 'Vendor terms',
			icon: 'fas fa-tags',
			link: VENDOR_TERMS_LINK,
			data: {
				translationKey: 'PURCHASING.MENU.TERMS',
				featureKey: PURCHASING_FEATURE,
				permissionKeys: [PermissionsEnum.VENDOR_TERMS_VIEW]
			}
		}
	]
};

/**
 * The purchasing pages (`@gauzy/plugin-purchasing-ui`, `docs/specs/features/procurement`): purchase orders, goods
 * receipts and vendor terms, over the routes of `@gauzy/plugin-purchasing`. Registered in
 * `apps/gauzy/src/plugin-ui.config.ts`. The definition names no feature of its own: the feature belongs to the
 * organization, which can change while the app is open, so the menu and the route ask for it each time.
 */
export const PurchasingUiPlugin: PluginUiDefinition = defineDeclarativePlugin('purchasing', {
	version: '0.1.0',
	location: 'page-sections',
	routes: [PURCHASING_ROUTE],
	// After Sales: `tasks` is the section that follows it.
	navMenu: [{ type: 'config', config: PURCHASING_NAV_GROUP, before: 'tasks' }]
});
