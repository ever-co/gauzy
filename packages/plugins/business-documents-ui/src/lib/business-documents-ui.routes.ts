import { PermissionsEnum } from '@gauzy/contracts';
import { PluginRouteInput } from '@gauzy/plugin-ui';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import { NUMBERING_SETTINGS_PATH } from './business-documents-ui.constants';

/**
 * Settings → Numbering (`/pages/settings/numbering`), a child of the core settings shell, loaded on first visit;
 * `SEQUENCES_VIEW`, as the API's reads.
 *
 * The feature is checked by the page and not by a guard: an organization's own switches are loaded with the
 * organization, after the guards of a reloaded page have run, so a guard would turn away an organization that has the
 * feature on by itself. With the feature off the page asks the API for nothing and only says so.
 */
export const NUMBERING_SETTINGS_ROUTE: PluginRouteInput = {
	location: 'settings-sections',
	path: NUMBERING_SETTINGS_PATH,
	loadComponent: () => import('./pages/numbering-page.component').then((m) => m.NumberingPageComponent),
	canActivate: [PermissionsGuard],
	data: {
		permissions: {
			only: [PermissionsEnum.SEQUENCES_VIEW],
			redirectTo: '/pages/settings'
		},
		selectors: {
			project: false,
			team: false,
			employee: false,
			date: false,
			organization: true
		}
	}
};
