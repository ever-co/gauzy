import { defineDeclarativePlugin, PluginNavItemInput, PluginRouteInput } from '@gauzy/plugin-ui';
import {
	ADMIN_CONSOLE_FEATURE,
	ADMIN_CONSOLE_LINK,
	ADMIN_CONSOLE_NAV_ID,
	ADMIN_CONSOLE_NAV_SECTION_ID,
	ADMIN_CONSOLE_PATH,
	ADMIN_CONSOLE_PERMISSIONS
} from './admin-console-ui.constants';
import { adminConsoleFeatureGuard } from './guards/admin-console-feature.guard';
import { adminConsolePermissionGuard } from './guards/admin-console-permission.guard';

/**
 * Settings → Administration (`/pages/settings/administration`) and its pages, loaded on the first visit. It opens
 * only with `FEATURE_ADMIN_CONSOLE` on for the tenant and one of the console's permissions, as the API's routes.
 */
export const ADMIN_CONSOLE_ROUTE: PluginRouteInput = {
	location: 'settings-sections',
	path: ADMIN_CONSOLE_PATH,
	loadChildren: () => import('./admin-console-ui.routes').then((m) => m.ADMIN_CONSOLE_ROUTES),
	canActivate: [adminConsoleFeatureGuard, adminConsolePermissionGuard],
	data: {
		permissions: { only: ADMIN_CONSOLE_PERMISSIONS, redirectTo: '/pages/settings' }
	}
};

/** The entry of the Settings menu; the menu hides it without the feature or without every permission. */
export const ADMIN_CONSOLE_NAV_ITEM: PluginNavItemInput = {
	id: ADMIN_CONSOLE_NAV_ID,
	title: 'Administration',
	icon: 'fas fa-server',
	link: ADMIN_CONSOLE_LINK,
	data: {
		translationKey: 'ADMIN_CONSOLE.TITLE',
		featureKey: ADMIN_CONSOLE_FEATURE,
		permissionKeys: ADMIN_CONSOLE_PERMISSIONS
	}
};

/**
 * Administration console UI plugin (`@gauzy/plugin-admin-console-ui`): background jobs with their history, workers,
 * queues and failed jobs, over the API of `@gauzy/plugin-admin-console`. Its texts are in the app's own language
 * files (`ADMIN_CONSOLE`), like the rest of the settings.
 */
export const AdminConsoleUiPlugin = defineDeclarativePlugin('admin-console', {
	version: '0.1.0',
	location: 'settings-sections',
	routes: [ADMIN_CONSOLE_ROUTE],
	navMenu: [
		{
			type: 'section' as const,
			sectionId: ADMIN_CONSOLE_NAV_SECTION_ID,
			items: [ADMIN_CONSOLE_NAV_ITEM]
		}
	]
});
