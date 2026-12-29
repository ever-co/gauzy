import { defineDeclarativePlugin, PluginNavItemInput, PluginRouteInput } from '@gauzy/plugin-ui';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import { subscriptionFeatureGuard } from './guards/subscription-feature.guard';
import {
	SUBSCRIPTION_FEATURE,
	SUBSCRIPTIONS_FALLBACK_LINK,
	SUBSCRIPTIONS_LINK,
	SUBSCRIPTIONS_NAV_ID,
	SUBSCRIPTIONS_NAV_SECTION_ID,
	SUBSCRIPTIONS_PATH,
	SUBSCRIPTIONS_VIEW_PERMISSIONS
} from './subscription-ui.constants';

/**
 * Sales → Subscriptions (`/pages/sales/subscriptions`) and its pages, loaded on the first visit. It opens only with
 * `FEATURE_SUBSCRIPTION` on and the permission to see subscriptions, as the API's routes.
 */
export const SUBSCRIPTIONS_ROUTE: PluginRouteInput = {
	location: 'sales-sections',
	path: SUBSCRIPTIONS_PATH,
	loadChildren: () => import('./subscription.routes').then((m) => m.SUBSCRIPTION_ROUTES),
	canActivate: [subscriptionFeatureGuard, PermissionsGuard],
	data: {
		permissions: { only: SUBSCRIPTIONS_VIEW_PERMISSIONS, redirectTo: SUBSCRIPTIONS_FALLBACK_LINK }
	}
};

/** The entry of the Sales menu; the menu hides it without the feature or without the permission. */
export const SUBSCRIPTIONS_NAV_ITEM: PluginNavItemInput = {
	id: SUBSCRIPTIONS_NAV_ID,
	title: 'Subscriptions',
	icon: 'fas fa-sync-alt',
	link: SUBSCRIPTIONS_LINK,
	data: {
		translationKey: 'SUBSCRIPTIONS.TITLE',
		featureKey: SUBSCRIPTION_FEATURE,
		permissionKeys: SUBSCRIPTIONS_VIEW_PERMISSIONS
	}
};

/**
 * Subscription UI plugin (`@gauzy/plugin-subscription-ui`): subscriptions, plans and billing runs, over the API of
 * `@gauzy/plugin-subscription`. Its texts are in the app's own language files (`SUBSCRIPTIONS`).
 */
export const SubscriptionUiPlugin = defineDeclarativePlugin('subscriptions', {
	version: '0.1.0',
	location: 'sales-sections',
	routes: [SUBSCRIPTIONS_ROUTE],
	navMenu: [
		{
			type: 'section' as const,
			sectionId: SUBSCRIPTIONS_NAV_SECTION_ID,
			items: [SUBSCRIPTIONS_NAV_ITEM]
		}
	]
});
