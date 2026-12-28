import { Type } from '@angular/core';
import { PermissionsEnum } from '@gauzy/contracts';
import { defineDeclarativePlugin, PluginNavItemInput, PluginRouteInput, PluginUiDefinition } from '@gauzy/plugin-ui';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import { taxFeatureGuard } from './tax-feature.guard';
import { FEATURE_TAX, TAX_PATHS, TAX_SETTINGS_FALLBACK, TAX_SETTINGS_NAV_SECTION_ID } from './tax-ui.constants';

/** One page of the plugin: its route, its entry in the Settings menu and the permission both ask for. */
interface ITaxSettingsPage {
	id: string;
	path: string;
	title: string;
	translationKey: string;
	icon: string;
	permission: PermissionsEnum;
	loadComponent: () => Promise<Type<unknown>>;
}

const TAX_SETTINGS_PAGES: readonly ITaxSettingsPage[] = [
	{
		id: 'settings-tax-categories',
		path: TAX_PATHS.categories,
		title: 'Tax categories',
		translationKey: 'TAX_ENGINE.MENU.CATEGORIES',
		icon: 'fas fa-tags',
		permission: PermissionsEnum.TAX_CATEGORIES_VIEW,
		loadComponent: () =>
			import('./pages/categories/tax-categories-page.component').then((m) => m.TaxCategoriesPageComponent)
	},
	{
		id: 'settings-tax-rates',
		path: TAX_PATHS.rates,
		title: 'Tax rates',
		translationKey: 'TAX_ENGINE.MENU.RATES',
		icon: 'fas fa-percent',
		permission: PermissionsEnum.TAX_RATES_VIEW,
		loadComponent: () => import('./pages/rates/tax-rates-page.component').then((m) => m.TaxRatesPageComponent)
	},
	{
		id: 'settings-tax-regimes',
		path: TAX_PATHS.regimes,
		title: 'Tax regimes',
		translationKey: 'TAX_ENGINE.MENU.REGIMES',
		icon: 'fas fa-globe',
		permission: PermissionsEnum.TAX_REGIMES_VIEW,
		loadComponent: () => import('./pages/regimes/tax-regimes-page.component').then((m) => m.TaxRegimesPageComponent)
	},
	{
		id: 'settings-tax-test-bench',
		path: TAX_PATHS.testBench,
		title: 'Tax test bench',
		translationKey: 'TAX_ENGINE.MENU.TEST_BENCH',
		icon: 'fas fa-calculator',
		// What the routes it asks take: resolving a rate and computing tax are reads of the rates.
		permission: PermissionsEnum.TAX_RATES_VIEW,
		loadComponent: () =>
			import('./pages/test-bench/tax-test-bench-page.component').then((m) => m.TaxTestBenchPageComponent)
	}
];

/** The pages as children of the core settings shell. */
export const TAX_SETTINGS_ROUTES: PluginRouteInput[] = TAX_SETTINGS_PAGES.map(
	({ path, permission, loadComponent }) => ({
		location: 'settings-sections',
		path,
		loadComponent,
		canActivate: [PermissionsGuard, taxFeatureGuard],
		data: {
			permissions: { only: [permission], redirectTo: TAX_SETTINGS_FALLBACK },
			selectors: { project: false, team: false, employee: false, date: false, organization: true }
		}
	})
);

/** The entries of the core Settings section. The menu hides one without the feature or without its permission. */
export const TAX_SETTINGS_NAV_ITEMS: PluginNavItemInput[] = TAX_SETTINGS_PAGES.map(
	({ id, title, icon, path, translationKey, permission }) => ({
		id,
		title,
		icon,
		link: `${TAX_SETTINGS_FALLBACK}/${path}`,
		data: { translationKey, featureKey: FEATURE_TAX, permissionKeys: [permission] }
	})
);

/**
 * Tax settings (`@gauzy/plugin-tax-ui`): the screens of the tax plugin's own routes — categories, rates with their
 * parts, regimes, and a test bench that shows how a document would be taxed. Its texts are part of the app's locale
 * files (`TAX_ENGINE`).
 */
export const TaxUiPlugin: PluginUiDefinition = defineDeclarativePlugin('tax', {
	version: '0.1.0',
	location: 'tax-sections',
	routes: TAX_SETTINGS_ROUTES,
	navMenu: [{ type: 'section', sectionId: TAX_SETTINGS_NAV_SECTION_ID, items: TAX_SETTINGS_NAV_ITEMS }],
	featureKey: FEATURE_TAX,
	permissionKeys: [
		PermissionsEnum.TAX_CATEGORIES_VIEW,
		PermissionsEnum.TAX_RATES_VIEW,
		PermissionsEnum.TAX_REGIMES_VIEW
	]
});
