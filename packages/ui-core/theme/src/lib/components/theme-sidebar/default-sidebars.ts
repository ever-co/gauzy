import { ISidebarConfig } from '@gauzy/ui-core/core';
import { ChangelogComponent } from './changelog/changelog.component';
import { ThemeSettingsComponent } from './theme-settings/theme-settings.component';

export const DEFAULT_SIDEBARS: { [id: string]: ISidebarConfig } = {
	changelog_sidebar: {
		loadComponent: () => ChangelogComponent,
		class: 'changelog-sidebar',
		actionItem: {
			id: 'changelog_sidebar',
			label: 'changelog sidebar',
			icon: 'gift-outline',
			// `toggle-layout` styles the header action; the second class names this action for tests.
			class: 'toggle-layout changelog-sidebar-action'
		}
	},
	settings_sidebar: {
		loadComponent: () => ThemeSettingsComponent,
		class: 'settings-sidebar',
		actionItem: {
			id: 'settings_sidebar',
			label: 'settings sidebar',
			icon: 'settings-2-outline',
			// `toggle-layout` styles the header action; the second class names this action for tests.
			class: 'toggle-layout settings-sidebar-action'
		}
	}
};
