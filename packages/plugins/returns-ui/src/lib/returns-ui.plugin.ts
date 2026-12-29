import { defineDeclarativePlugin, PluginNavItemInput, PluginRouteInput } from '@gauzy/plugin-ui';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import { returnsFeatureGuard } from './guards/returns-feature.guard';
import {
	RETURNS_FEATURE,
	RETURNS_LINK,
	RETURNS_NAV_ID,
	RETURNS_NAV_SECTION_ID,
	RETURNS_PATH,
	RETURNS_VIEW_PERMISSIONS
} from './returns-ui.constants';

/**
 * Sales → Returns (`/pages/sales/returns`) and its pages, loaded on the first visit. It opens only with
 * `FEATURE_RETURNS` on for the tenant and the permission to see returns, claims or exchanges, as the API's routes.
 */
export const RETURNS_ROUTE: PluginRouteInput = {
	location: 'sales-sections',
	path: RETURNS_PATH,
	loadChildren: () => import('./returns-ui.routes').then((m) => m.RETURNS_ROUTES),
	canActivate: [returnsFeatureGuard, PermissionsGuard],
	data: {
		permissions: { only: RETURNS_VIEW_PERMISSIONS, redirectTo: '/pages/dashboard' }
	}
};

/** The entry of the Sales menu; the menu hides it without the feature or without every permission. */
export const RETURNS_NAV_ITEM: PluginNavItemInput = {
	id: RETURNS_NAV_ID,
	title: 'Returns',
	icon: 'fas fa-undo',
	link: RETURNS_LINK,
	data: {
		translationKey: 'RETURNS.TITLE',
		featureKey: RETURNS_FEATURE,
		permissionKeys: RETURNS_VIEW_PERMISSIONS
	}
};

/**
 * Returns UI plugin (`@gauzy/plugin-returns-ui`): returns, claims, exchanges and return reasons, over the API of
 * `@gauzy/plugin-returns`. Its texts are in the app's own language files (`RETURNS`).
 */
export const ReturnsUiPlugin = defineDeclarativePlugin('returns', {
	version: '0.1.0',
	location: 'sales-sections',
	routes: [RETURNS_ROUTE],
	navMenu: [
		{
			type: 'section' as const,
			sectionId: RETURNS_NAV_SECTION_ID,
			items: [RETURNS_NAV_ITEM]
		}
	]
});
