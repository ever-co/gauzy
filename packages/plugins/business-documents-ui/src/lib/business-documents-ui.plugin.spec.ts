import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FeatureEnum, PermissionsEnum } from '@gauzy/contracts';
import { PLUGIN_NAV_BUILDER, PLUGIN_ROUTE_REGISTRY } from '@gauzy/plugin-ui';
import { BaseNavMenuComponent, NavMenuSectionItem, PermissionsGuard, Store } from '@gauzy/ui-core/core';
import { BusinessDocumentsUiPlugin, NUMBERING_NAV_ITEM } from './business-documents-ui.plugin';
import { NUMBERING_SETTINGS_ROUTE } from './business-documents-ui.routes';

/** The plugin: the page as a route, and its Settings entry only where the feature is on and the user may see it. */
describe('BusinessDocumentsUiPlugin', () => {
	/** Whether the app's own menu hides the entry, for a user and an organization. */
	function isHidden(permissions: PermissionsEnum[], features: string[]): boolean {
		const store = {
			hasAnyPermission: (...keys: PermissionsEnum[]) => keys.some((key) => permissions.includes(key)),
			hasFeatureEnabled: (feature: FeatureEnum) => features.includes(feature)
		} as Store;
		const { isSectionHidden } = BaseNavMenuComponent.prototype;
		return isSectionHidden.call({ _store: store }, NUMBERING_NAV_ITEM as NavMenuSectionItem);
	}

	it('registers the page and its entry in the core Settings section', () => {
		const nav = { addNavMenuItems: jest.fn(), addNavMenuSection: jest.fn() };
		const routes = { registerPageRoute: jest.fn() };
		TestBed.configureTestingModule({
			providers: [
				{ provide: PLUGIN_NAV_BUILDER, useValue: nav },
				{ provide: PLUGIN_ROUTE_REGISTRY, useValue: routes }
			]
		});
		BusinessDocumentsUiPlugin.bootstrap!(TestBed.inject(Injector));

		expect(routes.registerPageRoute).toHaveBeenCalledWith(NUMBERING_SETTINGS_ROUTE);
		expect(nav.addNavMenuItems).toHaveBeenCalledWith([NUMBERING_NAV_ITEM], 'settings', undefined);
		expect(NUMBERING_NAV_ITEM.link).toBe('/pages/settings/numbering');
	});

	it('shows no menu entry with the feature off, whatever the permissions', () => {
		expect(isHidden([PermissionsEnum.SEQUENCES_VIEW, PermissionsEnum.SEQUENCES_EDIT], [])).toBe(true);
	});

	it('shows the menu entry with the feature on, only with SEQUENCES_VIEW', () => {
		expect(isHidden([PermissionsEnum.SEQUENCES_VIEW], ['FEATURE_BUSINESS_DOCUMENTS'])).toBe(false);
		expect(isHidden([PermissionsEnum.SEQUENCES_EDIT], ['FEATURE_BUSINESS_DOCUMENTS'])).toBe(true);
	});

	it('guards the page with SEQUENCES_VIEW and loads it on first visit', async () => {
		expect(NUMBERING_SETTINGS_ROUTE).toMatchObject({
			location: 'settings-sections',
			path: 'numbering',
			canActivate: [PermissionsGuard],
			data: { permissions: { only: [PermissionsEnum.SEQUENCES_VIEW], redirectTo: '/pages/settings' } }
		});
		const route = NUMBERING_SETTINGS_ROUTE as { loadComponent: () => Promise<{ name: string }> };
		expect((await route.loadComponent()).name).toBe('NumberingPageComponent');
	});
});
